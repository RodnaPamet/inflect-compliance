/**
 * A ZIP of any size, from its arrival to the last record it becomes, against a
 * real database and both stores.
 *
 * What must hold: every file of the archive becomes exactly one record or is
 * reported with its reason, however often the job dies or runs twice; nothing
 * is unpacked before the whole archive was judged; and when the import is over
 * the archive is gone and no nameless bytes are left.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

import type { PrismaClient, Prisma } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import { prismaTestClient } from '../helpers/db';
import { freshBytes, MIB, openTestStore, openWorkspace, removeWorkspaces, sendParts, sha256, start, type TestStore, type Workspace } from '../helpers/pieces-fixture';
import { bigZip, deflatedOver, smallPart } from '../helpers/big-zip';
import { buildZip, type ZipPart } from '../helpers/zip-builder';
import { understateUncompressedSize } from '../helpers/zip-size-lie';
import { enqueue } from '@/app-layer/jobs/queue';
import { eraseUser } from '@/app-layer/jobs/dsar-erasure';
import { runEvidenceImport } from '@/app-layer/jobs/evidence-import';
import { runNis2ExternalUnpackJob } from '@/app-layer/jobs/nis2-external-unpack';
import type { EvidenceArchiveDetails } from '@/app-layer/schemas/stored-upload.schemas';
import { runArchiveImport } from '@/app-layer/services/archive-import';
import { ARCHIVE_IMPORT_RULES } from '@/app-layer/services/archive-import-rules';
import { sweepArchiveImports } from '@/app-layer/services/archive-import-sweep';
import * as uploadSweep from '@/app-layer/services/stored-upload-sweep';
import { finishStoredUpload } from '@/app-layer/services/stored-upload-finish';
import { STAFF_UPLOADS } from '@/app-layer/services/stored-upload-purposes';
import { getEvidenceImport, listEvidenceImports, startEvidenceImport } from '@/app-layer/usecases/evidence-bulk-import';
import { addNis2ExternalAssessmentFiles, createNis2ExternalAssessment, getNis2ExternalAssessment } from '@/app-layer/usecases/nis2-external-assessment';
import { completeStoredUpload, getStoredUpload } from '@/app-layer/usecases/stored-uploads';
import { getPermissionsForRole } from '@/lib/permissions';
import { decryptField, encryptField } from '@/lib/security/encryption';
import type { RangedBytes } from '@/lib/archive/zip-reader';
import { getStorageProvider } from '@/lib/storage';
import type { StorageProvider } from '@/lib/storage/types';

jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn(async () => ({ id: 'job' })) }));
jest.setTimeout(120_000);

const prisma: PrismaClient = prismaTestClient();
const queued = enqueue as unknown as jest.Mock;

describe.each(['local', 's3'] as const)('ZIP import, on the %s store', (storeName) => {
    const TAG = `zip-${storeName}-${randomUUID().slice(0, 8)}`;
    let root: string;
    let store: TestStore;
    let A: Workspace;
    let B: Workspace;
    let editor: RequestContext;
    let people = 0;

    const person = (role?: Parameters<Workspace['member']>[1]) => A.member(`p${(people += 1)}`, role);
    /** Every instance of the store: the one new files go to and the one a row names. */
    const provider = () => Object.getPrototypeOf(getStorageProvider()) as StorageProvider;
    const row = (id: string) => prisma.archiveImport.findUniqueOrThrow({ where: { id } });
    const run = (importId: string, options?: { workMs?: number; stop?: AbortSignal }) => runArchiveImport({ tenantId: A.id, importId }, options);
    const taken = async (folder: string) => (await prisma.evidence.findMany({ where: { tenantId: A.id, folder }, orderBy: { createdAt: 'asc' } })).map((e) => e.title);
    const objects = async () => (await prisma.fileRecord.findMany({ where: { tenantId: A.id }, select: { pathKey: true } })).map((f) => f.pathKey);
    /** Objects of the workspace at the store that no live record names. */
    async function nameless(): Promise<string[]> {
        const named = new Set((await prisma.fileRecord.findMany({ where: { tenantId: A.id, status: 'STORED' }, select: { pathKey: true } })).map((f) => f.pathKey));
        return (await store.keys(`tenants/${A.id}/`)).filter((key) => !named.has(key));
    }
    /** Every live record of the workspace has its bytes at the store. */
    async function expectNoRecordWithoutBytes(): Promise<void> {
        const files = await prisma.fileRecord.findMany({ where: { tenantId: A.id, status: 'STORED', scanStatus: { not: 'INFECTED' } }, select: { pathKey: true } });
        const held = new Set(await store.keys(`tenants/${A.id}/`));
        expect(files.filter((file) => !held.has(file.pathKey))).toEqual([]);
    }
    const GIB = 1024 ** 3;
    const disk = (freeBytes: number) => ({ freeBytes, totalBytes: 100 * GIB });
    /** Let the import read this instead of the archive it has. */
    async function readsInstead(importId: string, archive: RangedBytes): Promise<void> {
        await prisma.fileRecord.update({ where: { id: (await row(importId)).archiveFileRecordId! }, data: { sizeBytes: archive.sizeBytes } });
        jest.spyOn(provider(), 'readStream').mockImplementation((_key, range) => archive.read(range!.start!, range!.end!));
    }
    /** Something that happens while the store takes the next file, and then the write itself. */
    function duringNextWrite(what: (key: string) => Promise<unknown>, order: 'before' | 'after' = 'before') {
        const { write } = provider();
        jest.spyOn(provider(), 'write').mockImplementationOnce(async function (this: StorageProvider, ...args) {
            if (order === 'before') await what(args[0]);
            const written = await write.apply(this, args);
            if (order === 'after') await what(args[0]);
            return written;
        });
    }
    /** From now on it is so much later. Undone by `restoreAllMocks`. */
    function later(ms: number): void {
        const at = performance.timeOrigin + performance.now() + ms;
        jest.spyOn(Date, 'now').mockImplementation(() => at);
    }
    async function begin(parts: ZipPart[] | Buffer, options: EvidenceArchiveDetails = {}, ctx = editor): Promise<string> {
        const bytes = Buffer.isBuffer(parts) ? parts : buildZip(parts);
        const started = await startEvidenceImport(ctx, new File([new Uint8Array(bytes)], 'Доказателства.zip', { type: 'application/zip' }), options);
        return started.import.jobId;
    }
    /** An archive's own folder in the register, so a test counts only what it made. */
    const folder = () => `f-${randomUUID().slice(0, 8)}`;
    const text = (name: string): ZipPart => ({ name, body: `${name} ${randomUUID()}` });

    beforeAll(async () => {
        root = await fs.mkdtemp(path.join(os.tmpdir(), TAG));
        store = await openTestStore(storeName, root);
        A = await openWorkspace(prisma, `${TAG}-a`);
        B = await openWorkspace(prisma, `${TAG}-b`);
        editor = await A.member('editor');
        await A.member('owner', 'OWNER');
    });
    afterEach(async () => {
        jest.restoreAllMocks();
        // A few archives at a time in the deployment: none may be left holding a turn.
        await prisma.archiveImport.updateMany({
            where: { tenantId: { in: [A.id, B.id] }, endedAt: null },
            data: { status: 'FAILED', failureCode: 'IMPORT_FAILED', endedAt: new Date(), workingUntil: null, archiveFileRecordId: null },
        });
    });
    afterAll(async () => {
        await removeWorkspaces(prisma, [A.id, B.id]);
        await store.close();
        await prisma.$disconnect();
    });

    describe('what an archive becomes', () => {
        it('is one evidence for each file, exactly as if it had been uploaded, and the archive is gone', async () => {
            const { id: controlId } = await prisma.control.create({ data: { tenantId: A.id, name: 'Access', code: `C-${randomUUID().slice(0, 8)}` } });
            const f = folder();
            const [pdf, big] = [freshBytes(2000), freshBytes(9 * MIB)];
            const id = await begin(
                [{ name: 'policies/', body: '' }, { name: 'policies/access.pdf', body: pdf, store: true }, { name: 'big.docx', body: big, store: true }],
                { controlId, folder: f, category: 'Policy', retentionUntil: '2031-01-31' },
            );
            expect(queued).toHaveBeenLastCalledWith('evidence-import', { tenantId: A.id, importId: id }, { jobId: `evidence-import-${id}` });
            expect(await getEvidenceImport(editor, id)).toMatchObject({ jobId: id, fileName: 'Доказателства.zip', state: 'waiting', progress: null, result: null, failure: null });
            const { pathKey } = await prisma.fileRecord.findFirstOrThrow({ where: { id: (await row(id)).archiveFileRecordId! } });
            expect(await store.has(pathKey)).toBe(true);

            expect(await run(id)).toEqual({ outcome: 'DONE', entries: 2, imported: 2, leftOut: 0 });

            const evidence = await prisma.evidence.findMany({ where: { tenantId: A.id, folder: f }, include: { fileRecord: true }, orderBy: { createdAt: 'asc' } });
            expect(evidence).toMatchObject([
                {
                    title: 'access.pdf', type: 'FILE', status: 'DRAFT', category: 'Policy', retentionPolicy: 'FIXED_DATE', retentionUntil: new Date('2031-01-31'),
                    fileRecord: { sha256: sha256(pdf), sizeBytes: 2000, mimeType: 'application/pdf', originalName: 'access.pdf', status: 'STORED', uploadedByUserId: editor.userId },
                },
                { title: 'big.docx', fileRecord: { sha256: sha256(big), sizeBytes: big.length } },
            ]);
            expect(sha256(await store.bytesOf(evidence[1].fileRecord!.pathKey))).toBe(sha256(big));
            expect(await prisma.evidenceControlLink.count({ where: { controlId, evidenceId: { in: evidence.map((e) => e.id) } } })).toBe(2);
            const audits = await prisma.auditLog.findMany({ where: { tenantId: A.id, entityId: evidence[0].id } });
            expect(audits.map((a) => [a.action, a.userId])).toContainEqual(['EVIDENCE_FILE_UPLOADED', editor.userId]);

            expect(await store.has(pathKey)).toBe(false);
            expect(await prisma.fileRecord.findFirstOrThrow({ where: { pathKey } })).toMatchObject({ status: 'DELETED', deletedAt: expect.any(Date) });
            expect(await getEvidenceImport(editor, id)).toMatchObject({
                state: 'completed', progress: { extracted: 2, skipped: 0, errored: 0, totalEntries: 2 }, result: { details: { extracted: 2, skipReasons: [] } },
            });
            expect(await nameless()).toEqual([]);
        });

        it('names every file it leaves out, and why, and takes the rest', async () => {
            const f = folder();
            const id = await begin([
                text('good.txt'),
                text('../../outside.txt'),
                text('C:\\Users\\a.txt'),
                { name: 'link.pdf', body: '/etc/passwd', madeBy: 3, attributes: (0o120777 << 16) >>> 0 },
                { ...text('secret.pdf'), encrypted: true },
                { ...text('old.pdf'), method: 9 },
                { name: 'zeros.pdf', body: Buffer.alloc(3 * MIB) },
                text('inner/more.zip'),
                text('run.exe'),
                text('README'),
                { name: 'nothing.txt', body: '' },
                { name: 'twice.txt', body: 'the first' },
                { name: 'twice.txt', body: 'the last' },
                text('__MACOSX/._good.txt'),
                text('.DS_Store'),
                text('тест/Политика.txt'),
            ], { folder: f });
            expect(await run(id)).toMatchObject({ outcome: 'DONE', entries: 14, imported: 3, leftOut: 11 });
            expect((await getEvidenceImport(editor, id)).result).toEqual({
                details: {
                    extracted: 3, skipped: 11, errored: 0,
                    skipReasons: [
                        { path: '../../outside.txt', reason: 'unsafe-path' },
                        { path: 'C:\\Users\\a.txt', reason: 'unsafe-path' },
                        { path: 'link.pdf', reason: 'not-a-file' },
                        { path: 'secret.pdf', reason: 'encrypted' },
                        { path: 'old.pdf', reason: 'unknown-compression' },
                        { path: 'zeros.pdf', reason: 'zip-bomb-ratio' },
                        { path: 'inner/more.zip', reason: 'nested-archive' },
                        { path: 'run.exe', reason: 'extension-not-allowed' },
                        { path: 'README', reason: 'extension-not-allowed' },
                        { path: 'nothing.txt', reason: 'empty' },
                        { path: 'twice.txt', reason: 'duplicate-name' },
                    ],
                },
            });
            expect(await taken(f)).toEqual(['good.txt', 'twice.txt', 'Политика.txt']);
            const last = await prisma.evidence.findFirstOrThrow({ where: { tenantId: A.id, folder: f, title: 'twice.txt' }, include: { fileRecord: true } });
            expect((await store.bytesOf(last.fileRecord!.pathKey)).toString()).toBe('the last');
        });

        it('takes the rest when one file is damaged or was found infected before', async () => {
            const f = folder();
            const infected = freshBytes(500);
            await prisma.fileRecord.create({
                data: { tenantId: A.id, uploadedByUserId: editor.userId, pathKey: `tenants/${A.id}/evidence/${randomUUID()}`, originalName: 'x', mimeType: 'application/pdf', sizeBytes: 500, sha256: sha256(infected), status: 'STORED', scanStatus: 'INFECTED' },
            });
            const bytes = buildZip([{ name: 'broken.txt', body: 'plain text '.repeat(300) }, { name: 'bad.pdf', body: infected, store: true }, text('good.txt')]);
            bytes.fill(0xff, 45, 70);
            const id = await begin(bytes, { folder: f });
            expect(await run(id)).toMatchObject({ outcome: 'DONE', imported: 1, leftOut: 2 });
            expect((await getEvidenceImport(editor, id)).result!.details).toEqual({
                extracted: 1, skipped: 0, errored: 2, skipReasons: [{ path: 'broken.txt', reason: 'damaged' }, { path: 'bad.pdf', reason: 'infected' }],
            });
            expect(await taken(f)).toEqual(['good.txt']);
            expect((await nameless()).length).toBe(0);
        });

        it('shares the stored bytes of a file the workspace already has', async () => {
            const f = folder();
            const same = freshBytes(700);
            const before = await objects();
            const id = await begin([{ name: 'a.pdf', body: same, store: true }, { name: 'b.pdf', body: same, store: true }], { folder: f });
            expect(await run(id)).toMatchObject({ outcome: 'DONE', imported: 2 });
            expect(await taken(f)).toEqual(['a.pdf', 'b.pdf']);
            // The archive's record and one for both files.
            expect((await objects()).length).toBe(before.length + 2);
            expect(await nameless()).toEqual([]);
        });

        it('keeps the archive when something else came to hold the same file', async () => {
            const id = await begin([text('a.txt')]);
            const fileRecordId = (await row(id)).archiveFileRecordId!;
            await prisma.evidence.create({ data: { tenantId: A.id, title: 'holds it', type: 'FILE', fileRecordId } });
            await run(id);
            const file = await prisma.fileRecord.findUniqueOrThrow({ where: { id: fileRecordId } });
            expect(file.status).toBe('STORED');
            expect(await store.has(file.pathKey)).toBe(true);
        });
    });

    describe('what is refused before anything is unpacked', () => {
        const refused = async (parts: ZipPart[] | Buffer, code: string) => {
            const write = jest.spyOn(provider(), 'write');
            const f = folder();
            const id = await begin(parts, { folder: f });
            write.mockClear();
            expect(await run(id)).toMatchObject({ outcome: 'FAILED', failureCode: code, imported: 0 });
            expect(write).not.toHaveBeenCalled();
            expect(await getEvidenceImport(editor, id)).toMatchObject({ state: 'failed', failure: { code, message: expect.any(String) }, failedReason: expect.any(String) });
            expect(await taken(f)).toEqual([]);
            expect(await nameless()).toEqual([]);
        };

        it('what is no ZIP, and one with no file in it', async () => {
            await refused(Buffer.from('this is not a zip'), 'ARCHIVE_UNREADABLE');
            await refused([{ name: 'folder/', body: '' }, text('__MACOSX/._x.txt')], 'ARCHIVE_EMPTY');
        });

        it('one with more files than are taken from one archive', async () => {
            jest.replaceProperty(ARCHIVE_IMPORT_RULES.EVIDENCE, 'maxFiles', 3);
            await refused([text('a.txt'), text('b.txt'), text('c.txt'), text('d.txt')], 'TOO_MANY_FILES');
            await refused(Array.from({ length: 13 }, (_, i) => ({ name: `d${i}/`, body: '' })), 'TOO_MANY_FILES');
        });

        it('one that says it unpacks to more than a terabyte', async () => {
            // Two files whose stated sizes are honest to the 100:1 rule because they are too small to judge.
            const huge = (name: string): ZipPart => ({ ...text(name), zip64: true, claimsBytes: 600 * 1024 ** 3 });
            await refused([huge('a.txt'), huge('b.txt')], 'TOO_LARGE_UNPACKED');
        });

        it('one whose files share the same packed bytes', async () => {
            await refused([{ name: 'a.txt', body: 'x'.repeat(500) }, { name: 'b.txt', body: 'x'.repeat(500), sharesWith: 0 }], 'ARCHIVE_UNSAFE');
        });

        it('one that a disk with nothing else on it could not hold', async () => {
            jest.spyOn(provider(), 'diskSpace').mockResolvedValue(disk(95 * GIB));
            await refused([{ ...text('a.txt'), zip64: true, claimsBytes: 60 * GIB }, { ...text('b.txt'), zip64: true, claimsBytes: 60 * GIB }], 'NO_SPACE');
        });
    });

    describe('room on the disk', () => {
        const two = () => [{ name: 'a.txt', body: freshBytes(2000), store: true }, { name: 'b.txt', body: freshBytes(2000), store: true }];

        it('is waited for with the archive kept, when all of it does not fit though its first file would', async () => {
            const f = folder();
            const write = jest.spyOn(provider(), 'write');
            const id = await begin(two(), { folder: f });
            write.mockClear();
            const space = jest.spyOn(provider(), 'diskSpace').mockResolvedValue(disk(10 * GIB + 3000));
            expect(await run(id)).toMatchObject({ outcome: 'WAITING', waitMs: 300_000, imported: 0 });
            expect(await run(id)).toMatchObject({ outcome: 'WAITING' });
            expect(write).not.toHaveBeenCalled();
            expect(await getEvidenceImport(editor, id)).toMatchObject({ state: 'active', waitsForRoom: true, failure: null });
            expect((await row(id)).workingUntil).toBeNull();
            space.mockResolvedValue(disk(50 * GIB));
            expect(await run(id)).toMatchObject({ outcome: 'DONE', imported: 2 });
            expect(await getEvidenceImport(editor, id)).toMatchObject({ waitsForRoom: false });
            expect(await taken(f)).toEqual(['a.txt', 'b.txt']);
        });

        it('is waited for on the way too, and what was taken in stays', async () => {
            const f = folder();
            const id = await begin(two(), { folder: f });
            const space = jest.spyOn(provider(), 'diskSpace').mockResolvedValue(disk(10 * GIB));
            // The whole archive, whether it could ever fit, and the first file.
            for (let i = 0; i < 3; i++) space.mockResolvedValueOnce(disk(50 * GIB));
            expect(await run(id)).toMatchObject({ outcome: 'WAITING', imported: 1 });
            space.mockResolvedValue(disk(50 * GIB));
            expect(await run(id)).toMatchObject({ outcome: 'DONE', imported: 2 });
            expect(await taken(f)).toEqual(['a.txt', 'b.txt']);
        });

        it('is waited for a day, and then the import ends by name and its archive goes', async () => {
            const id = await begin(two());
            jest.spyOn(provider(), 'diskSpace').mockResolvedValue(disk(10 * GIB));
            await run(id);
            await prisma.archiveImport.update({ where: { id }, data: { roomShortSince: new Date(Date.now() - 25 * 3_600_000) } });
            expect(await run(id)).toMatchObject({ outcome: 'FAILED', failureCode: 'NO_SPACE' });
            expect(await nameless()).toEqual([]);
        });

        it('is asked for the archive and what comes out of it before the first piece is sent', async () => {
            const ctx = await person();
            const zip = { purpose: 'EVIDENCE_ARCHIVE' as const, fileName: 'a.zip', mimeType: 'application/zip' };
            const bytes = freshBytes(MIB);
            jest.spyOn(provider(), 'diskSpace').mockResolvedValue(disk(10 * GIB + 1.5 * MIB));
            await expect(start(ctx, bytes, zip)).rejects.toMatchObject({ details: { reason: 'UPLOAD_NO_SPACE' } });
            // The same bytes that are no archive fit.
            await expect(start(ctx, bytes)).resolves.toMatchObject({ status: 'OPEN' });
        });
    });

    describe('an archive past 4 GiB from a tool that knows no 64-bit numbers', () => {
        /** Take what is written and keep none of it: only what the store is given counts here. */
        const keepNothing = () => {
            const names: string[] = [];
            jest.spyOn(provider(), 'write').mockImplementation(async (key, source) => {
                names.push(key);
                const hash = createHash('sha256');
                let sizeBytes = 0;
                for await (const chunk of source as Readable) { hash.update(chunk as Buffer); sizeBytes += (chunk as Buffer).length; }
                return { sha256: hash.digest('hex'), sizeBytes };
            });
            return names;
        };

        it('gives every file, the ones after 4 GiB too', async () => {
            const f = folder();
            const id = await begin([text('x.txt')], { folder: f });
            await readsInstead(id, bigZip([
                smallPart('Документи/a.txt', 'first'), { name: 'film.mov', packed: [{ piece: freshBytes(MIB), times: 5 * 1024 }], sizeBytes: 5 * GIB }, smallPart('c.txt', 'third'),
            ]));
            expect(await run(id)).toMatchObject({ outcome: 'DONE', imported: 2, leftOut: 1 });
            const files = await prisma.evidence.findMany({ where: { tenantId: A.id, folder: f }, include: { fileRecord: true }, orderBy: { createdAt: 'asc' } });
            expect(files.map((e) => [e.title, e.fileRecord!.sha256])).toEqual([['a.txt', sha256(Buffer.from('first'))], ['c.txt', sha256(Buffer.from('third'))]]);
        });

        // 1 MiB that packs to a fiftieth, so 4 GiB of it is no bomb.
        const mebibyte = Buffer.concat([randomBytes(20_000), Buffer.alloc(MIB - 20_000)]);
        const table = (times: number) => ({ name: 'table.csv', deflated: true, ...deflatedOver(mebibyte, times) });

        it('takes a file whose stated size lost 4 GiB, whole', async () => {
            const f = folder();
            const id = await begin([text('x.txt')], { folder: f });
            await readsInstead(id, bigZip([table(4097), smallPart('b.txt', 'after it')]));
            const names = keepNothing();
            expect(await run(id)).toMatchObject({ outcome: 'DONE', imported: 2 });
            const { fileRecord } = await prisma.evidence.findFirstOrThrow({ where: { tenantId: A.id, folder: f, title: 'table.csv' }, include: { fileRecord: true } });
            expect(fileRecord!.sizeBytes).toBe(4097 * MIB);
            await prisma.fileRecord.updateMany({ where: { tenantId: A.id, pathKey: { in: names } }, data: { status: 'DELETED' } });
        });

        it('asks for the room the larger size takes before going on, and waits for it', async () => {
            const id = await begin([text('x.txt')]);
            // What it holds passes the size it states at once.
            await readsInstead(id, bigZip([{ ...table(4097), sizeBytes: 1000 }]));
            jest.spyOn(provider(), 'diskSpace').mockResolvedValue(disk(11 * GIB));
            expect(await run(id)).toMatchObject({ outcome: 'WAITING', waitMs: 300_000, imported: 0 });
            await prisma.archiveImport.updateMany({ where: { id }, data: { roomShortSince: new Date(0) } });
            expect(await run(id)).toMatchObject({ outcome: 'FAILED', failureCode: 'NO_SPACE' });
        });

        it('still reads one that the larger size would make a bomb as a false size', async () => {
            const id = await begin([text('x.txt')]);
            await readsInstead(id, bigZip([{ name: 'zeros.csv', deflated: true, ...deflatedOver(Buffer.alloc(MIB), 4097), sizeBytes: 1000 }]));
            expect(await run(id)).toMatchObject({ outcome: 'FAILED', failureCode: 'ARCHIVE_UNSAFE', imported: 0 });
        });
    });

    describe('what stops an import on its way', () => {
        it('a file larger than the archive said: everything before it is kept, nothing after it is read', async () => {
            const f = folder();
            const bytes = understateUncompressedSize(buildZip([text('a.txt'), { name: 'liar.txt', body: 'y'.repeat(9000) }, text('z.txt')]), 'liar.txt', 200);
            const id = await begin(bytes, { folder: f });
            expect(await run(id)).toMatchObject({ outcome: 'FAILED', failureCode: 'ARCHIVE_UNSAFE', imported: 1 });
            expect(await taken(f)).toEqual(['a.txt']);
            expect((await getEvidenceImport(editor, id)).result!.details).toMatchObject({ extracted: 1, skipReasons: [{ path: 'liar.txt', reason: 'damaged' }] });
            expect(await nameless()).toEqual([]);
        });

        it.each([
            ['left the workspace', { status: 'DEACTIVATED' }, 'STARTER_LEFT'],
            ['may no longer upload', { role: 'READER' }, 'NOT_PERMITTED'],
        ] as Array<[string, Prisma.TenantMembershipUpdateManyMutationInput, string]>)('a starter who %s, before the archive is read', async (_label, change, code) => {
            const ctx = await person();
            const f = folder();
            const id = await begin([text('a.txt')], { folder: f }, ctx);
            await prisma.tenantMembership.updateMany({ where: { tenantId: A.id, userId: ctx.userId }, data: change });
            const read = jest.spyOn(provider(), 'readStream');
            expect(await run(id)).toMatchObject({ outcome: 'FAILED', failureCode: code });
            expect(read).not.toHaveBeenCalled();
            expect(await taken(f)).toEqual([]);
            expect(await nameless()).toEqual([]);
        });

        it('a custom role narrowed while the import was unpacking', async () => {
            const ctx = await person();
            const f = folder();
            const id = await begin([text('a.txt'), text('b.txt')], { folder: f }, ctx);
            const editorSet = getPermissionsForRole('EDITOR');
            const role = await prisma.tenantCustomRole.create({
                data: { tenantId: A.id, name: `narrow-${f}`, baseRole: 'EDITOR', permissionsJson: { ...editorSet, evidence: { ...editorSet.evidence, upload: false } } },
            });
            const now = jest.spyOn(Date, 'now');
            const { write } = provider();
            jest.spyOn(provider(), 'write').mockImplementationOnce(async function (this: StorageProvider, ...args) {
                const written = await write.apply(this, args);
                await prisma.tenantMembership.updateMany({ where: { tenantId: A.id, userId: ctx.userId }, data: { customRoleId: role.id } });
                // A minute and a half later.
                const later = performance.timeOrigin + performance.now() + 90_000;
                now.mockImplementation(() => later);
                return written;
            });
            expect(await run(id)).toMatchObject({ outcome: 'FAILED', failureCode: 'NOT_PERMITTED', imported: 0 });
            expect(await taken(f)).toEqual([]);
            now.mockRestore();
            expect(await nameless()).toEqual([]);
        });

        it('a control that is gone', async () => {
            const { id: controlId } = await prisma.control.create({ data: { tenantId: A.id, name: 'Gone', code: `C-${randomUUID().slice(0, 8)}` } });
            const id = await begin([text('a.txt')], { controlId });
            await prisma.control.delete({ where: { id: controlId } });
            expect(await run(id)).toMatchObject({ outcome: 'FAILED', failureCode: 'TARGET_GONE' });
        });

        it('a revoked API key, though its person may still upload; and a live one runs as the key', async () => {
            const key = await prisma.tenantApiKey.create({
                data: { tenantId: A.id, name: 'CI', keyPrefix: 'iflk_x', keyHash: randomUUID(), scopes: ['evidence:write'], createdById: editor.userId },
            });
            const asKey = { ...editor, apiKeyId: key.id };
            const f = folder();
            expect(await run(await begin([text('a.txt')], { folder: f }, asKey))).toMatchObject({ outcome: 'DONE', imported: 1 });
            const id = await begin([text('b.txt')], { folder: f }, asKey);
            await prisma.tenantApiKey.update({ where: { id: key.id }, data: { revokedAt: new Date() } });
            expect(await run(id)).toMatchObject({ outcome: 'FAILED', failureCode: 'STARTER_LEFT' });
            expect(await taken(f)).toEqual(['a.txt']);
        });
    });

    describe('dying, waiting and running twice', () => {
        /** Let the job die at the n-th call of a store's method, the way a killed worker does: nothing after it runs. */
        function dieAt(method: 'write' | 'readStream', call: number, after = false) {
            const real = provider()[method] as (...args: unknown[]) => unknown;
            let calls = 0;
            return jest.spyOn(provider(), method).mockImplementation(async function (this: StorageProvider, ...args: unknown[]) {
                if ((calls += 1) !== call) return real.apply(this, args);
                if (after) await real.apply(this, args);
                throw new Error('killed');
            } as never);
        }

        it.each([['before', false], ['after', true]])('goes on where a run died %s it had stored a file: none lost, none twice', async (_label, after) => {
            const f = folder();
            const id = await begin([text('a.txt'), text('skipped.exe'), text('b.txt'), text('c.txt')], { folder: f });
            const dying = dieAt('write', 2, after);
            await expect(run(id)).rejects.toThrow('killed');
            dying.mockRestore();
            expect(await row(id)).toMatchObject({ status: 'RUNNING', nextEntry: 2, importedCount: 1, skippedCount: 1, faults: 1, entryPathKey: expect.any(String), workingUntil: null });
            expect(await run(id)).toMatchObject({ outcome: 'DONE', entries: 4, imported: 3, leftOut: 1 });
            expect(await taken(f)).toEqual(['a.txt', 'b.txt', 'c.txt']);
            expect(await nameless()).toEqual([]);
        });

        it('goes on when it died right after a record was committed, and does again what follows it', async () => {
            const f = folder();
            const id = await begin([text('a.txt'), text('b.txt')], { folder: f });
            const after = jest.spyOn(ARCHIVE_IMPORT_RULES.EVIDENCE, 'after').mockRejectedValueOnce(new Error('killed'));
            await expect(run(id)).rejects.toThrow('killed');
            expect(await run(id)).toMatchObject({ outcome: 'DONE', imported: 2 });
            expect(await taken(f)).toEqual(['a.txt', 'b.txt']);
            const [a, b] = await prisma.evidence.findMany({ where: { tenantId: A.id, folder: f }, orderBy: { createdAt: 'asc' } });
            expect(after.mock.calls.map((call) => call[2])).toEqual([a.id, a.id, b.id]);
        });

        it('removes what a write that was cut off left on the disk', async () => {
            if (store.bucket) return;
            const f = folder();
            const id = await begin([text('a.txt')], { folder: f });
            const { entryPathKey } = await prisma.archiveImport.update({
                where: { id }, data: { status: 'RUNNING', entryCount: 1, entryStorage: 'local', entryPathKey: `tenants/${A.id}/evidence/2026/12/${randomUUID()}_a.txt` },
            });
            const half = path.join(root, `${entryPathKey}.tmp.${randomUUID()}`);
            await fs.mkdir(path.dirname(half), { recursive: true });
            await fs.writeFile(half, 'half');
            expect(await nameless()).toHaveLength(1);
            expect(await run(id)).toMatchObject({ outcome: 'DONE', imported: 1 });
            expect(await nameless()).toEqual([]);
        });

        it('a run that lost its turn stops without a record or bytes, and the other finishes', async () => {
            const f = folder();
            const id = await begin([text('a.txt'), text('b.txt')], { folder: f });
            const { write } = provider();
            let overtaking: Promise<unknown> = Promise.resolve();
            jest.spyOn(provider(), 'write').mockImplementationOnce(async function (this: StorageProvider, ...args) {
                const [key, source, options] = args;
                const bytes = Buffer.concat(await (source as Readable).toArray());
                // Its turn lapsed while it was reading, and another run took the import to its end.
                await prisma.archiveImport.update({ where: { id }, data: { workingUntil: new Date(0) } });
                overtaking = run(id);
                await overtaking;
                return write.call(this, key, bytes, options);
            });
            expect(await run(id)).toMatchObject({ outcome: 'NOT_RUNNING' });
            expect(await overtaking).toMatchObject({ outcome: 'DONE', imported: 2 });
            expect(await taken(f)).toEqual(['a.txt', 'b.txt']);
            expect(await nameless()).toEqual([]);
        });

        it('a run that lost its turn while the next one was starting records nothing, so no record loses its bytes', async () => {
            const f = folder();
            const id = await begin([text('a.txt'), text('b.txt')], { folder: f });
            const { authorize } = ARCHIVE_IMPORT_RULES.EVIDENCE;
            let started!: () => void;
            let goOn!: () => void;
            const nextStarted = new Promise<void>((resolve) => { started = resolve; });
            const firstIsOver = new Promise<void>((resolve) => { goOn = resolve; });
            let next: Promise<unknown> = Promise.resolve();
            duringNextWrite(async () => {
                // Its turn could not be moved on, as when the database is away for two minutes.
                await prisma.archiveImport.update({ where: { id }, data: { workingUntil: new Date(0) } });
                // The next run has read the row, and asks for the starter's permission as this one records.
                jest.spyOn(ARCHIVE_IMPORT_RULES.EVIDENCE, 'authorize').mockImplementationOnce(async (...args) => { started(); await firstIsOver; return authorize(...args); });
                next = run(id);
                await nextStarted;
            }, 'after');
            expect(await run(id)).toMatchObject({ outcome: 'NOT_RUNNING' });
            goOn();
            expect(await next).toMatchObject({ outcome: 'DONE', imported: 2 });
            expect(await taken(f)).toEqual(['a.txt', 'b.txt']);
            await expectNoRecordWithoutBytes();
            expect(await nameless()).toEqual([]);
        });

        it('never removes an object that a record names, whatever the row says', async () => {
            const f = folder();
            const first = await begin([text('a.txt')], { folder: f });
            await run(first);
            const { fileRecord } = await prisma.evidence.findFirstOrThrow({ where: { tenantId: A.id, folder: f }, include: { fileRecord: true } });
            const id = await begin([text('b.txt')], { folder: f });
            await prisma.archiveImport.update({ where: { id }, data: { status: 'RUNNING', entryCount: 1, entryPathKey: fileRecord!.pathKey, entryStorage: storeName } });
            expect(await run(id)).toMatchObject({ outcome: 'DONE', imported: 1 });
            await expectNoRecordWithoutBytes();
        });

        it.each([[90_000], [0]])('leaves no bytes when its starter was erased while a file was written, and it took %i ms more', async (ms) => {
            const ctx = await person();
            const id = await begin([text('a.txt'), text('b.txt')], {}, ctx);
            const { write } = provider();
            jest.spyOn(provider(), 'write').mockImplementationOnce(async function (this: StorageProvider, key, source, options) {
                const bytes = Buffer.concat(await (source as Readable).toArray());
                await prisma.tenantMembership.deleteMany({ where: { userId: ctx.userId } });
                await prisma.fileRecord.updateMany({ where: { uploadedByUserId: ctx.userId }, data: { uploadedByUserId: editor.userId } });
                await eraseUser(ctx.userId);
                expect(await prisma.archiveImport.count({ where: { id } })).toBe(0);
                const written = await write.call(this, key, bytes, options);
                if (ms > 0) later(ms);
                return written;
            });
            expect(await run(id)).toMatchObject({ outcome: 'NOT_RUNNING' });
            jest.restoreAllMocks();
            expect(await nameless()).toEqual([]);
        });

        it('stops between two files, and inside a long one, when the worker is told to stop, and goes on after it', async () => {
            const f = folder();
            const id = await begin([text('a.txt'), text('b.txt'), text('c.txt')], { folder: f });
            const between = new AbortController();
            duringNextWrite(async () => between.abort(), 'after');
            expect(await run(id, { stop: between.signal })).toMatchObject({ outcome: 'WAITING', waitMs: 5000, imported: 1 });

            const inside = new AbortController();
            const { write } = provider();
            jest.spyOn(provider(), 'write').mockImplementationOnce(function (this: StorageProvider, key, source, options) {
                // A source that says nothing more: without the signal this write would never end.
                const silent = source as Readable;
                setTimeout(() => inside.abort(), 50);
                return write.call(this, key, Readable.from((async function* () {
                    yield Buffer.from('half');
                    await new Promise((_resolve, reject) => silent.once('error', reject));
                })()), options);
            });
            expect(await run(id, { stop: inside.signal })).toMatchObject({ outcome: 'WAITING', waitMs: 5000, imported: 1 });
            expect(await row(id)).toMatchObject({ faults: 0, workingUntil: null });
            expect(await run(id)).toMatchObject({ outcome: 'DONE', imported: 3 });
            expect(await taken(f)).toEqual(['a.txt', 'b.txt', 'c.txt']);
            expect(await nameless()).toEqual([]);
        });

        it('gives up on a file that never stores, and takes the others', async () => {
            const f = folder();
            const id = await begin([text('a.txt'), text('b.txt')], { folder: f });
            const dying = dieAt('write', 1);
            await expect(run(id)).rejects.toThrow('killed');
            dying.mockRestore();
            await prisma.archiveImport.update({ where: { id }, data: { faults: 24 } });
            expect(await run(id)).toMatchObject({ outcome: 'DONE', imported: 1, leftOut: 1 });
            expect((await getEvidenceImport(editor, id)).result!.details.skipReasons).toEqual([{ path: 'a.txt', reason: 'not-saved' }]);
            expect(await taken(f)).toEqual(['b.txt']);
        });

        it('unpacks two archives at a time in the deployment, one large one at most, so a small one goes past it', async () => {
            const f = folder();
            const large = { data: { isLarge: true } };
            const held = { data: { status: 'RUNNING', workingUntil: new Date(Date.now() + 60_000) } };
            const [big, bigToo, small, smallToo] = [
                await begin([text('a.txt'), text('b.txt')], { folder: f }), await begin([text('c.txt')], { folder: f }),
                await begin([text('d.txt')], { folder: f }), await begin([text('e.txt')], { folder: f }),
            ];
            for (const id of [big, bigToo]) await prisma.archiveImport.update({ where: { id }, ...large });
            await prisma.archiveImport.update({ where: { id: big }, ...held });
            // Somebody's archive of many gigabytes is being unpacked.
            expect(await run(bigToo)).toMatchObject({ outcome: 'WAITING', waitMs: expect.any(Number) });
            expect(await row(bigToo)).toMatchObject({ status: 'WAITING', nextEntry: 0 });
            expect(await run(big)).toMatchObject({ outcome: 'WAITING' });
            expect(await run(small)).toMatchObject({ outcome: 'DONE' });
            await prisma.archiveImport.update({ where: { id: bigToo }, data: { status: 'RUNNING', isLarge: true, workingUntil: new Date(Date.now() + 60_000) } });
            expect(await run(smallToo)).toMatchObject({ outcome: 'WAITING' });

            await prisma.archiveImport.updateMany({ where: { id: { in: [big, bigToo] } }, data: { workingUntil: null } });
            // Out of time at once, and another large one waits.
            expect(await run(big, { workMs: -1 })).toMatchObject({ outcome: 'WAITING', waitMs: expect.any(Number) });
            expect((await row(big)).workingUntil).toBeNull();
            expect(await run(bigToo)).toMatchObject({ outcome: 'DONE' });
            // Only a small one waits any more, and it has its own place.
            expect(await run(big, { workMs: -1 })).toMatchObject({ outcome: 'DONE', imported: 2 });
            expect(await run(smallToo)).toMatchObject({ outcome: 'DONE' });
            expect((await taken(f)).sort()).toEqual(['a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt']);
        });

        it('never starts an import beside itself', async () => {
            const id = await begin([text('a.txt')]);
            await prisma.archiveImport.update({ where: { id }, data: { status: 'RUNNING', leaseHolder: 'the other run', workingUntil: new Date(Date.now() + 60_000) } });
            expect(await run(id)).toMatchObject({ outcome: 'WAITING' });
            expect(await row(id)).toMatchObject({ leaseHolder: 'the other run', importedCount: 0 });
        });

        it('one waiting for room holds nobody back', async () => {
            const [waits, goes] = [await begin([text('a.txt')]), await begin([text('b.txt')])];
            await prisma.archiveImport.update({ where: { id: waits }, data: { roomShortSince: new Date() } });
            expect(await run(goes, { workMs: -1 })).toMatchObject({ outcome: 'DONE' });
        });

        it('counts one as large by its own size, or once its list says what it unpacks to', async () => {
            const { id: fileId } = await prisma.fileRecord.findFirstOrThrow({ where: { id: (await row(await begin([text('a.txt')]))).archiveFileRecordId! } });
            expect(await prisma.archiveImport.findFirstOrThrow({ where: { archiveFileRecordId: fileId } })).toMatchObject({ isLarge: false });
            const id = await begin([{ ...text('a.txt'), zip64: true, claimsBytes: 600 * MIB }]);
            const write = jest.spyOn(provider(), 'write');
            expect(await run(id)).toMatchObject({ outcome: 'WAITING', waitMs: 1000 });
            expect(await row(id)).toMatchObject({ isLarge: true, workingUntil: null });
            expect(write).not.toHaveBeenCalled();
            expect(await run(id)).toMatchObject({ outcome: 'DONE' });
            expect((await row(await begin(freshBytes(26 * MIB)))).isLarge).toBe(true);
        });

        it('a person has ten unfinished imports at most, whichever way the archive comes', async () => {
            const ctx = await person();
            for (let i = 0; i < 10; i++) await begin([text(`${i}.txt`)], {}, ctx);
            const refusal = { status: 409, details: { reason: 'TOO_MANY_IMPORTS' } };
            const write = jest.spyOn(provider(), 'write');
            await expect(begin([text('x.txt')], {}, ctx)).rejects.toMatchObject(refusal);
            expect(write).not.toHaveBeenCalled();
            await expect(start(ctx, freshBytes(10), { purpose: 'EVIDENCE_ARCHIVE', fileName: 'a.zip', mimeType: 'application/zip' })).rejects.toMatchObject(refusal);
            await expect(begin([text('x.txt')])).resolves.toEqual(expect.any(String));
            await prisma.archiveImport.updateMany({ where: { startedByUserId: ctx.userId }, data: { status: 'FAILED', failureCode: 'IMPORT_FAILED', endedAt: new Date(), archiveFileRecordId: null } });
            await expect(begin([text('x.txt')], {}, ctx)).resolves.toEqual(expect.any(String));
        });

        describe('a job queued before imports had rows', () => {
            /** What the version before this left in the queue. */
            async function old(ctx = editor) {
                const f = folder();
                const { archiveFileRecordId } = await row(await begin([text('a.txt'), text('b.txt')], {}, ctx));
                await prisma.archiveImport.deleteMany({ where: { archiveFileRecordId } });
                const { pathKey } = await prisma.fileRecord.findUniqueOrThrow({ where: { id: archiveFileRecordId! } });
                const payload = {
                    tenantId: A.id, initiatedByUserId: ctx.userId, stagingPathKey: pathKey, stagingFileRecordId: archiveFileRecordId!, controlId: null,
                    category: 'Policy', folder: f, retentionUntilIso: null,
                };
                return { f, payload: payload as unknown as Parameters<typeof runEvidenceImport>[0] };
            }

            it('is imported when no worker had it yet, once', async () => {
                const { f, payload } = await old();
                const dying = dieAt('write', 2);
                await expect(runEvidenceImport(payload, true)).rejects.toThrow('killed');
                dying.mockRestore();
                expect(await runEvidenceImport(payload, false)).toMatchObject({ outcome: 'DONE', imported: 2 });
                expect(await taken(f)).toEqual(['a.txt', 'b.txt']);
                expect(await prisma.evidence.count({ where: { tenantId: A.id, folder: f, category: 'Policy' } })).toBe(2);
                expect(await runEvidenceImport(payload, false)).toMatchObject({ outcome: 'NOT_RUNNING' });
                expect(await nameless()).toEqual([]);
            });

            it('is not begun again when one had, and its archive goes', async () => {
                const { f, payload } = await old();
                expect(await runEvidenceImport(payload)).toMatchObject({ outcome: 'NOT_RUNNING' });
                expect(await taken(f)).toEqual([]);
                expect(await nameless()).toEqual([]);
            });
        });

        it('does nothing for an import that is over', async () => {
            const id = await begin([text('a.txt')]);
            await run(id);
            expect(await run(id)).toMatchObject({ outcome: 'NOT_RUNNING' });
        });
    });

    describe('sent in pieces', () => {
        it('is imported once, whatever is repeated', async () => {
            const ctx = await person();
            const f = folder();
            const bytes = buildZip([{ name: 'a.pdf', body: freshBytes(10 * MIB), store: true }, text('b.txt')]);
            const upload = await start(ctx, bytes, { purpose: 'EVIDENCE_ARCHIVE', fileName: 'big.zip', mimeType: 'application/x-zip-compressed', details: { folder: f } });
            await sendParts(ctx, upload, bytes);
            await completeStoredUpload(ctx, STAFF_UPLOADS, upload.id);
            queued.mockClear();
            expect(await finishStoredUpload({ tenantId: A.id, uploadId: upload.id })).toEqual({ outcome: 'DONE' });
            expect(await finishStoredUpload({ tenantId: A.id, uploadId: upload.id })).toEqual({ outcome: 'DONE' });
            const { result } = await getStoredUpload(ctx, STAFF_UPLOADS, upload.id);
            const importId = result!.recordId;
            // Asked for twice under one id, which the queue holds as one job.
            expect(new Set(queued.mock.calls.map((call) => call[2].jobId))).toEqual(new Set([`evidence-import-${importId}`]));
            expect((await listEvidenceImports(ctx)).imports).toMatchObject([{ jobId: importId, fileName: 'big.zip', state: 'waiting' }]);
            expect(await run(importId)).toMatchObject({ outcome: 'DONE', imported: 2 });
            expect((await taken(f)).sort()).toEqual(['a.pdf', 'b.txt']);
            expect(await prisma.archiveImport.count({ where: { tenantId: A.id, startedByUserId: ctx.userId } })).toBe(1);
        });

        it('takes only a ZIP, and only from who may upload evidence', async () => {
            const ctx = await person();
            await expect(start(ctx, freshBytes(10), { purpose: 'EVIDENCE_ARCHIVE', fileName: 'a.pdf' })).rejects.toThrow('FILE_TYPE_NOT_ALLOWED');
            await expect(start(await person('READER'), freshBytes(10), { purpose: 'EVIDENCE_ARCHIVE', fileName: 'a.zip', mimeType: 'application/zip' })).rejects.toMatchObject({ status: 403 });
        });
    });

    describe('who sees an import', () => {
        it('anybody of the workspace who uploads evidence opens one; the list is the person\'s own; nobody else sees it', async () => {
            const ctx = await person();
            const id = await begin([text('a.txt')], {}, ctx);
            expect((await getEvidenceImport(editor, id)).jobId).toBe(id);
            expect((await listEvidenceImports(editor)).imports.map((i) => i.jobId)).not.toContain(id);
            await expect(getEvidenceImport(await B.member(`x${(people += 1)}`), id)).rejects.toMatchObject({ status: 404 });
            await expect(getEvidenceImport(await person('READER'), id)).rejects.toMatchObject({ status: 403 });
        });

        it('a look at one that went quiet asks for its job again', async () => {
            const id = await begin([text('a.txt')]);
            queued.mockClear();
            await getEvidenceImport(editor, id);
            expect(queued).not.toHaveBeenCalled();
            await prisma.$executeRaw`UPDATE "ArchiveImport" SET "updatedAt" = now() - interval '3 minutes' WHERE "id" = ${id}`;
            await getEvidenceImport(editor, id);
            expect(queued).toHaveBeenCalledTimes(1);
        });

        it('the list says how each stands, without the files it left out, and asks again for a quiet one', async () => {
            const ctx = await person();
            const [quiet, over] = [await begin([text('a.txt')], {}, ctx), await begin([text('b.txt'), text('c.exe')], {}, ctx)];
            await run(over);
            await prisma.$executeRaw`UPDATE "ArchiveImport" SET "updatedAt" = now() - interval '3 minutes' WHERE "id" = ${quiet}`;
            queued.mockClear();
            const { imports: listed, endedCut } = await listEvidenceImports(ctx);
            expect(listed).toMatchObject([{ jobId: quiet, state: 'waiting', result: null }, { jobId: over, state: 'completed' }]);
            expect(endedCut).toBe(false);
            expect(listed[1].result).toEqual({ details: { extracted: 1, skipped: 1, errored: 0 } });
            expect(queued.mock.calls.map((call) => call[1].importId)).toEqual([quiet]);
            expect((await getEvidenceImport(ctx, over)).result!.details.skipReasons).toEqual([{ path: 'c.exe', reason: 'extension-not-allowed' }]);
        });

        it('a long import stays on the list however many short ones follow it, and is there when it ends', async () => {
            const ctx = await person();
            const long = await begin([text('a.txt')], {}, ctx);
            const short: string[] = [];
            for (let i = 0; i < 21; i++) {
                short.push(await begin([text('b.txt')], {}, ctx));
                await run(short[i]);
            }
            const during = await listEvidenceImports(ctx);
            // Every one is told apart, the first short one is the one left off, and the list says so.
            expect(during.imports.map((i) => i.jobId)).toEqual([long, ...short.slice(1).reverse()]);
            expect(during.imports[0].state).toBe('waiting');
            expect(during.endedCut).toBe(true);
            await run(long);
            expect((await listEvidenceImports(ctx)).imports[0]).toMatchObject({ jobId: long, state: 'completed' });
        });
    });

    describe('tidying', () => {
        const aged = (id: string, days: number) => prisma.$executeRawUnsafe(
            `ALTER TABLE "ArchiveImport" DISABLE TRIGGER archive_import_one_way`,
        ).then(() => prisma.$executeRawUnsafe(
            `UPDATE "ArchiveImport" SET "createdAt" = now() - interval '${days} days', "updatedAt" = now() - interval '${days} days', "endedAt" = "endedAt" - interval '${days} days' WHERE "id" = '${id}'`,
        )).then(() => prisma.$executeRawUnsafe(`ALTER TABLE "ArchiveImport" ENABLE TRIGGER archive_import_one_way`));

        it('asks again for lost ones, ends what a week did not finish, and forgets old ones', async () => {
            const [lost, hopeless, old, fresh] = [await begin([text('a.txt')]), await begin([text('b.txt')]), await begin([text('c.txt')]), await begin([text('d.txt')])];
            await run(old);
            await aged(lost, 1);
            await aged(hopeless, 8);
            await aged(old, 31);
            queued.mockClear();
            expect(await sweepArchiveImports({ tenantId: A.id })).toMatchObject({ askedAgain: 1, givenUp: 1, rowsDeleted: 1 });
            expect(queued.mock.calls.map((call) => call[1].importId)).toEqual([lost]);
            expect(await row(hopeless)).toMatchObject({ status: 'FAILED', failureCode: 'IMPORT_FAILED', archiveFileRecordId: null });
            expect(await prisma.archiveImport.count({ where: { id: { in: [old, fresh] } } })).toBe(1);
            await run(lost);
            await run(fresh);
            expect(await nameless()).toEqual([]);
        });

        it('one import that cannot be ended holds back no other', async () => {
            const [stuck, lost] = [await begin([text('a.txt')]), await begin([text('b.txt')])];
            await aged(stuck, 9);
            await aged(lost, 8);
            const { ended } = ARCHIVE_IMPORT_RULES.EVIDENCE;
            jest.spyOn(ARCHIVE_IMPORT_RULES.EVIDENCE, 'ended').mockImplementation(async (db, of, failure) => {
                if (of.id === stuck) throw new Error('stuck');
                return ended(db, of, failure);
            });
            expect(await sweepArchiveImports({ tenantId: A.id })).toMatchObject({ givenUp: 1 });
            expect([(await row(stuck)).status, (await row(lost)).status]).toEqual(['WAITING', 'FAILED']);
            jest.restoreAllMocks();
            await sweepArchiveImports({ tenantId: A.id });
        });

        it('what a person wrote beside an archive is encrypted, and no sweep needs to read it', async () => {
            const id = await begin([text('a.txt')], { folder: 'Клиент Х' });
            const stored = async () => (await prisma.$queryRaw<Array<{ importOptions: string }>>`SELECT "importOptions" FROM "ArchiveImport" WHERE "id" = ${id}`)[0].importOptions;
            expect(await stored()).toMatch(/^v[12]:/);
            const rewrite = (value: string) => prisma.$executeRaw`UPDATE "ArchiveImport" SET "importOptions" = ${value} WHERE "id" = ${id}`;
            await expect(rewrite('{"folder":"other"}')).rejects.toThrow('ARCHIVE_IMPORT_IMMUTABLE');
            // A key rotation writes the same text again, as another ciphertext.
            await rewrite(encryptField(JSON.stringify({ folder: 'Клиент Х' })));
            expect(JSON.parse(decryptField(await stored()))).toEqual({ folder: 'Клиент Х' });
            // Under a key that is gone.
            const spoiled = Buffer.from((await stored()).slice(3), 'base64');
            spoiled[spoiled.length - 1] ^= 1;
            await rewrite(`v1:${spoiled.toString('base64')}`);
            await expect(getEvidenceImport(editor, id)).rejects.toThrow();
            await aged(id, 8);
            expect(await sweepArchiveImports({ tenantId: A.id })).toMatchObject({ givenUp: 1 });
            expect(await nameless()).toEqual([]);
        });

        it('an erased person leaves no import and no archive, whatever became of their other uploads', async () => {
            const ctx = await person();
            jest.spyOn(uploadSweep, 'removeUploadsWithoutSender').mockRejectedValue(new Error('one of them cannot be read'));
            const id = await begin([text('a.txt')], {}, ctx);
            const { pathKey } = await prisma.fileRecord.findFirstOrThrow({ where: { id: (await row(id)).archiveFileRecordId! } });
            await prisma.tenantMembership.deleteMany({ where: { userId: ctx.userId } });
            // Files name who uploaded them, and the operator hands those over before an erasure.
            await prisma.fileRecord.updateMany({ where: { uploadedByUserId: ctx.userId }, data: { uploadedByUserId: editor.userId } });
            await eraseUser(ctx.userId);
            expect(await prisma.archiveImport.findUnique({ where: { id } })).toBeNull();
            expect(await store.has(pathKey)).toBe(false);
        });
    });

    describe('an external NIS2 assessment', () => {
        let admin: RequestContext;
        beforeAll(async () => { admin = await A.member('admin', 'ADMIN'); });
        const zipFile = (parts: ZipPart[], name = 'dump.zip') => new File([new Uint8Array(buildZip(parts))], name, { type: 'application/zip' });
        const unpack = (archiveId: string) => runNis2ExternalUnpackJob({ tenantId: A.id, archiveId });

        it('takes each document in as an upload of its own, names every entry, and keeps the archive', async () => {
            const { id } = await createNis2ExternalAssessment(admin, { title: 'Client' });
            const added = await addNis2ExternalAssessmentFiles(admin, id, [zipFile([
                text('policies/incident.txt'), { name: 'twin.txt', body: 'the same' }, { name: 'copy.txt', body: 'the same' }, text('photo.png'), text('inner/more.zip'), text('../up.txt'),
            ])]);
            const archiveId = added.archives[0].id;
            queued.mockClear();
            expect(await unpack(archiveId)).toMatchObject({ outcome: 'DONE', entries: 6, imported: 2 });
            const detail = await getNis2ExternalAssessment(admin, id);
            expect(detail.files.map((file) => file.originalName)).toEqual(['policies/incident.txt', 'twin.txt']);
            expect(detail.archives[0]).toMatchObject({ status: 'UNPACKED', statusReason: null, entryCount: 6, addedCount: 2, duplicateCount: 1, refusedCount: 3 });
            expect(detail.archives[0].entries).toEqual([
                { name: 'policies/incident.txt', outcome: 'ADDED' },
                { name: 'twin.txt', outcome: 'ADDED' },
                { name: 'copy.txt', outcome: 'DUPLICATE' },
                { name: 'photo.png', outcome: 'REFUSED', code: 'FILE_TYPE_NOT_ALLOWED' },
                { name: 'inner/more.zip', outcome: 'REFUSED', code: 'NESTED_ARCHIVE' },
                { name: '../up.txt', outcome: 'REFUSED', code: 'UNSAFE_PATH' },
            ]);
            expect(queued.mock.calls.filter((call) => call[0] === 'nis2-external-extract')).toHaveLength(2);
            const stored = await prisma.nis2ExternalAssessmentArchive.findUniqueOrThrow({ where: { id: archiveId }, include: { fileRecord: true } });
            expect(await store.has(stored.fileRecord.pathKey)).toBe(true);
            expect(await unpack(archiveId)).toMatchObject({ outcome: 'NOT_RUNNING' });
            expect(await nameless()).toEqual([]);
        });

        it('is never an empty success, and one that could not be unpacked may be uploaded again', async () => {
            const { id } = await createNis2ExternalAssessment(admin, { title: 'Client' });
            const file = zipFile([text('photo.png')]);
            const first = (await addNis2ExternalAssessmentFiles(admin, id, [file])).archives[0].id;
            await unpack(first);
            const [archive] = (await getNis2ExternalAssessment(admin, id)).archives;
            expect(archive).toMatchObject({ status: 'FAILED', statusReason: 'NO_USABLE_ENTRY', refusedCount: 1 });
            expect((await addNis2ExternalAssessmentFiles(admin, id, [file])).archives).toHaveLength(1);
        });

        it('a look at the assessment asks again for an archive that went quiet, and only for that one', async () => {
            const { id } = await createNis2ExternalAssessment(admin, { title: 'Client' });
            const add = async (name: string) => (await addNis2ExternalAssessmentFiles(admin, id, [zipFile([text(name)])])).archives[0].id;
            const [lost, quiet, works, fresh, done] = [await add('a.txt'), await add('b.txt'), await add('c.txt'), await add('d.txt'), await add('e.txt')];
            await unpack(done);
            for (const archiveId of [quiet, works]) await prisma.archiveImport.create({ data: { tenantId: A.id, importKind: 'NIS2_EXTERNAL', targetId: archiveId, startedByUserId: admin.userId, archiveName: 'x' } });
            const old = [lost, quiet, works, done];
            await prisma.$executeRaw`UPDATE "Nis2ExternalAssessmentArchive" SET "createdAt" = now() - interval '3 hours' WHERE "id" = ANY(${old})`;
            await prisma.$executeRaw`UPDATE "ArchiveImport" SET "updatedAt" = now() - interval '3 minutes' WHERE "targetId" = ${quiet}`;
            queued.mockClear();
            const asked = () => queued.mock.calls.map((call) => call[1].archiveId).sort();
            await getNis2ExternalAssessment(admin, id);
            expect(asked()).toEqual([lost, quiet].sort());
            expect(asked()).not.toContain(fresh);
            // A queue that is away fails neither the page nor the archive.
            queued.mockRejectedValueOnce(new Error('redis is away'));
            expect((await getNis2ExternalAssessment(admin, id)).archives.filter((a) => a.status === 'PENDING')).toHaveLength(4);
        });

        it('says how far an archive is, and whether it waits for room', async () => {
            const { id } = await createNis2ExternalAssessment(admin, { title: 'Client' });
            const archiveId = (await addNis2ExternalAssessmentFiles(admin, id, [zipFile([text('a.txt'), text('b.txt')])])).archives[0].id;
            const shown = async () => (await getNis2ExternalAssessment(admin, id)).archives[0];
            expect(await shown()).toMatchObject({ status: 'PENDING', progress: null, waitsForRoom: false });
            await prisma.archiveImport.create({ data: {
                tenantId: A.id, importKind: 'NIS2_EXTERNAL', targetId: archiveId, startedByUserId: admin.userId, archiveName: 'x',
                status: 'RUNNING', entryCount: 2, nextEntry: 1, importedCount: 1, roomShortSince: new Date(),
            } });
            expect(await shown()).toMatchObject({ status: 'PENDING', progress: { done: 1, total: 2 }, waitsForRoom: true });
        });

        it('takes ten waiting archives from one person, and names the next as one too many', async () => {
            const busy = await person('ADMIN');
            const { id } = await createNis2ExternalAssessment(admin, { title: 'Client' });
            const added = await addNis2ExternalAssessmentFiles(busy, id, Array.from({ length: 11 }, (_, i) => zipFile([text(`${i}.txt`)], `${i}.zip`)));
            expect(added.archives).toHaveLength(10);
            expect(added.refused).toEqual([{ originalName: '10.zip', code: 'TOO_MANY_WAITING' }]);
            const piece = { purpose: 'NIS2_EXTERNAL_ARCHIVE' as const, targetId: id, fileName: 'a.zip', mimeType: 'application/zip' };
            await expect(start(busy, freshBytes(10), piece)).rejects.toMatchObject({ status: 409, details: { reason: 'TOO_MANY_WAITING' } });
            await expect(start(admin, freshBytes(10), piece)).resolves.toMatchObject({ status: 'OPEN' });
        });

        it('stops when the uploader is no administrator any more, or the assessment is over, and says so on its row', async () => {
            const other = await person('ADMIN');
            const { id } = await createNis2ExternalAssessment(admin, { title: 'Client' });
            const mine = (await addNis2ExternalAssessmentFiles(admin, id, [zipFile([text('a.txt')])])).archives[0].id;
            const theirs = (await addNis2ExternalAssessmentFiles(other, id, [zipFile([text('b.txt')])])).archives[0].id;
            await prisma.tenantMembership.updateMany({ where: { userId: other.userId }, data: { role: 'EDITOR' } });
            await unpack(theirs);
            await prisma.nis2ExternalAssessment.update({ where: { id }, data: { status: 'EVALUATED' } });
            await unpack(mine);
            const reasons = new Map((await getNis2ExternalAssessment(admin, id)).archives.map((a) => [a.id, a.statusReason]));
            expect([reasons.get(theirs), reasons.get(mine)]).toEqual(['UPLOADER_NOT_AUTHORISED', 'NOT_COLLECTING']);
        });

        it('goes on where a run died: no document lost, none twice, every entry reported once', async () => {
            const { id } = await createNis2ExternalAssessment(admin, { title: 'Client' });
            const archiveId = (await addNis2ExternalAssessmentFiles(admin, id, [zipFile([text('a.txt'), text('b.txt'), text('c.txt')])])).archives[0].id;
            const { write } = provider();
            let writes = 0;
            const dying = jest.spyOn(provider(), 'write').mockImplementation(async function (this: StorageProvider, ...args) {
                const written = await write.apply(this, args);
                if ((writes += 1) === 2) throw new Error('killed');
                return written;
            });
            await expect(unpack(archiveId)).rejects.toThrow('killed');
            dying.mockRestore();
            expect(await unpack(archiveId)).toMatchObject({ outcome: 'DONE' });
            expect((await getNis2ExternalAssessment(admin, id)).archives[0]).toMatchObject({ entryCount: 3, addedCount: 3, duplicateCount: 0 });
        });

        it('arrives in pieces', async () => {
            const { id } = await createNis2ExternalAssessment(admin, { title: 'Client' });
            const bytes = buildZip([text('a.txt')]);
            const upload = await start(admin, bytes, { purpose: 'NIS2_EXTERNAL_ARCHIVE', targetId: id, fileName: 'dump.zip', mimeType: 'application/zip' });
            await sendParts(admin, upload, bytes);
            await completeStoredUpload(admin, STAFF_UPLOADS, upload.id);
            await finishStoredUpload({ tenantId: A.id, uploadId: upload.id });
            const { result } = await getStoredUpload(admin, STAFF_UPLOADS, upload.id);
            expect(await unpack(result!.recordId)).toMatchObject({ outcome: 'DONE', imported: 1 });
            expect((await getNis2ExternalAssessment(admin, id)).archives[0]).toMatchObject({ id: result!.recordId, status: 'UNPACKED' });
        });
    });

    describe('memory', () => {
        it('stays flat while an entry of a gigabyte goes through', async () => {
            const f = folder();
            const id = await begin([text('a.txt')], { folder: f });
            const piece = freshBytes(MIB);
            // The archive is made as it is read: a stored file of a gigabyte, and the directory that lists it.
            const { head, tail, crc } = await gigabyteArchive(piece, GIB);
            await prisma.fileRecord.update({ where: { id: (await row(id)).archiveFileRecordId! }, data: { sizeBytes: head.length + GIB + tail.length } });
            jest.spyOn(provider(), 'readStream').mockImplementation((_key, range) => Readable.from((function* (): Generator<Buffer> {
                const [from, to] = [range!.start!, range!.end! + 1];
                if (from >= head.length + GIB - 200_000) return yield Buffer.concat([piece.subarray(-200_000), tail]).subarray(from - (head.length + GIB - 200_000), to - (head.length + GIB - 200_000));
                yield head;
                for (let i = 0; i < 1024; i++) yield piece;
            })()));
            expect(crc).toBeGreaterThan(0);
            // The stand-in for a bucket keeps the parts it is sent, so there the bytes are only hashed;
            // that the store's own write holds one part is storage-streams-and-large-objects.test.ts.
            if (store.bucket) jest.spyOn(provider(), 'write').mockImplementation(async (_key, source) => {
                const hash = createHash('sha256');
                let sizeBytes = 0;
                for await (const chunk of source as Readable) { hash.update(chunk as Buffer); sizeBytes += (chunk as Buffer).length; }
                return { sha256: hash.digest('hex'), sizeBytes };
            });
            // A gigabyte is a large one: it goes back for the large ones' place.
            expect(await run(id)).toMatchObject({ outcome: 'WAITING', waitMs: 1000 });
            const peak = watchMemory();
            expect(await run(id)).toMatchObject({ outcome: 'DONE', imported: 1 });
            // Half the entry: garbage not yet collected counts too, an entry held whole would be above it at once.
            expect(peak()).toBeLessThan(GIB / 2);
            const evidence = await prisma.evidence.findFirstOrThrow({ where: { tenantId: A.id, folder: f }, include: { fileRecord: true } });
            expect(evidence.fileRecord!.sizeBytes).toBe(GIB);
        });
    });
});

describe('the database', () => {
    const TAG = `zip-db-${randomUUID().slice(0, 8)}`;
    afterAll(() => removeWorkspaces(prisma, [TAG]));

    it('refuses an import that goes back, changes what it was asked, or ends without settling every file', async () => {
        const { userId } = await (await openWorkspace(prisma, TAG)).member('p');
        const file = await prisma.fileRecord.create({
            data: { tenantId: TAG, uploadedByUserId: userId, pathKey: `tenants/${TAG}/temp/a.zip`, originalName: 'a.zip', mimeType: 'application/zip', sizeBytes: 1, sha256: 'x', status: 'STORED' },
        });
        const base = { tenantId: TAG, importKind: 'EVIDENCE', archiveName: 'a.zip', archiveFileRecordId: file.id };
        const { id } = await prisma.archiveImport.create({ data: base });
        const change = (data: Prisma.ArchiveImportUncheckedUpdateInput) => prisma.archiveImport.update({ where: { id }, data });
        await expect(change({ importOptions: '{}' })).rejects.toThrow('ARCHIVE_IMPORT_IMMUTABLE');
        await expect(change({ status: 'DONE', endedAt: new Date(), archiveFileRecordId: null, entryCount: 0 })).rejects.toThrow('ARCHIVE_IMPORT_ONE_WAY');
        await change({ status: 'RUNNING', entryCount: 2, nextEntry: 1, importedCount: 1 });
        await expect(change({ nextEntry: 0, importedCount: 0 })).rejects.toThrow('ARCHIVE_IMPORT_IMMUTABLE');
        await expect(change({ status: 'DONE', endedAt: new Date(), archiveFileRecordId: null })).rejects.toThrow('ArchiveImport_status_shape');
        await expect(change({ archiveFileRecordId: null })).rejects.toThrow('ArchiveImport_kind_shape');
        await expect(change({ entryPathKey: 'tenants/somebody-else/evidence/x', entryStorage: 'local' })).rejects.toThrow('ArchiveImport_entry_key_in_tenant');
        await change({ status: 'FAILED', failureCode: 'NO_SPACE', endedAt: new Date(), archiveFileRecordId: null });
        await expect(change({ importedCount: 2 })).rejects.toThrow();
    });
});

/** The bytes around a stored entry of `size` bytes made of `piece` over and over: its header, and the directory. */
async function gigabyteArchive(piece: Buffer, size: number): Promise<{ head: Buffer; tail: Buffer; crc: number }> {
    const { crc32 } = await import('node:zlib');
    let crc = 0;
    for (let at = 0; at < size; at += piece.length) crc = crc32(piece, crc);
    const whole = buildZip([{ name: 'huge.pdf', body: '', store: true, zip64: true, claimsBytes: size, claimsCrc: crc, gapBytes: size }]);
    const head = whole.subarray(0, whole.indexOf(Buffer.from([0x50, 0x4b, 1, 2])));
    return { head, tail: whole.subarray(head.length), crc };
}

function watchMemory(): () => number {
    const used = () => { const m = process.memoryUsage(); return m.arrayBuffers + m.heapUsed; };
    global.gc?.();
    const from = used();
    let highest = from;
    const timer = setInterval(() => { highest = Math.max(highest, used()); }, 20);
    return () => { clearInterval(timer); return highest - from; };
}
