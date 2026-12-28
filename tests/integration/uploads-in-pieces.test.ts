/**
 * A file sent in pieces, from its start to its record, against a real database
 * and both stores.
 *
 * What must hold: the record is the one an ordinary upload makes, made once
 * however often a step is repeated or dies; nothing is trusted from an earlier
 * request; and an upload that becomes no record leaves no bytes.
 */
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

import type { PrismaClient } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import { prisma as appPrisma } from '@/lib/prisma';
import { prismaTestClient } from '../helpers/db';
import {
    freshBytes, MIB, openTestStore, openWorkspace, removeWorkspaces, sendParts, sendTo, sha256, start, type TestStore, type Workspace,
} from '../helpers/pieces-fixture';
import { enqueue } from '@/app-layer/jobs/queue';
import { finishStoredUpload } from '@/app-layer/services/stored-upload-finish';
import { sweepStoredUploads } from '@/app-layer/services/stored-upload-sweep';
import { eraseUser } from '@/app-layer/jobs/dsar-erasure';
import { replaceEvidenceFile, uploadEvidenceFile } from '@/app-layer/usecases/evidence';
import { createNis2ExternalAssessment } from '@/app-layer/usecases/nis2-external-assessment';
import { STAFF_UPLOADS } from '@/app-layer/services/stored-upload-purposes';
import {
    addressUploadParts, cancelStoredUpload, completeStoredUpload, getStoredUpload, listStoredUploads, receiveUploadPart, type StoredUploadView,
} from '@/app-layer/usecases/stored-uploads';
import { runInTenantContext } from '@/lib/db-context';
import { getStorageProvider } from '@/lib/storage';
import type { StorageProvider } from '@/lib/storage/types';

jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn(async () => ({ id: 'job' })) }));
jest.setTimeout(120_000);

const prisma: PrismaClient = prismaTestClient();
const door = STAFF_UPLOADS;
const queued = enqueue as unknown as jest.Mock;

describe.each(['local', 's3'] as const)('uploads in pieces, on the %s store', (storeName) => {
    const TAG = `pieces-${storeName}-${randomUUID().slice(0, 8)}`;
    let store: TestStore;
    let A: Workspace;
    let B: Workspace;
    let owner: RequestContext;
    let people = 0;
    const opened: string[] = [];

    /** A new person each time, so no test meets another's open uploads. */
    const person = (role?: Parameters<Workspace['member']>[1]) => A.member(`p${(people += 1)}`, role);
    const row = (id: string) => prisma.storedUpload.findUniqueOrThrow({ where: { id } });
    const pieces = async (upload: { id: string }) => store.holdsPieces((await row(upload.id)).storeUploadRef!);
    /** Every instance of the store: the one new files go to and the one a row names. */
    const provider = () => Object.getPrototypeOf(getStorageProvider()) as StorageProvider;
    const finish = (upload: { id: string }) => finishStoredUpload({ tenantId: A.id, uploadId: upload.id });
    const audits = (entityId: string) => prisma.auditLog.findMany({ where: { tenantId: A.id, entityId }, orderBy: { createdAt: 'asc' } });
    const evidenceNamed = (title: string) => prisma.evidence.findMany({ where: { tenantId: A.id, title }, include: { fileRecord: true } });
    const control = () => prisma.control.create({ data: { tenantId: A.id, name: 'Backups', code: `C-${randomUUID().slice(0, 8)}` } });

    async function sent(ctx: RequestContext, bytes: Buffer, over: Parameters<typeof start>[2] = {}): Promise<StoredUploadView> {
        const upload = await start(ctx, bytes, over);
        await sendParts(ctx, upload, bytes);
        return completeStoredUpload(ctx, door, upload.id);
    }

    beforeAll(async () => {
        store = await openTestStore(storeName, `/tmp/${TAG}`);
        A = await openWorkspace(prisma, `${TAG}-a`);
        B = await openWorkspace(prisma, `${TAG}-b`);
        owner = await A.member('owner', 'OWNER');
    });
    afterEach(() => jest.restoreAllMocks());
    afterAll(async () => {
        await removeWorkspaces(prisma, [A.id, B.id, ...opened]);
        await store.close();
        await prisma.$disconnect();
    });

    describe('what the file becomes', () => {
        it('is the evidence an ordinary upload makes, in the name of who sent it', async () => {
            const ctx = await person();
            const { id: controlId } = await control();
            const bytes = freshBytes(17 * MIB);
            const upload = await start(ctx, bytes, { details: { title: 'Backup report', folder: 'Q4', description: 'What <b>it</b> shows', controlIds: [controlId] } });
            expect(upload).toMatchObject({ status: 'OPEN', partSizeBytes: 8 * MIB, partCount: 3 });
            await sendParts(ctx, upload, bytes);
            expect(await completeStoredUpload(ctx, door, upload.id)).toMatchObject({ status: 'RECEIVED' });
            expect(queued).toHaveBeenCalledWith('stored-upload-finish', { tenantId: A.id, uploadId: upload.id }, { jobId: `stored-upload-finish-${upload.id}` });
            expect(await finish(upload)).toEqual({ outcome: 'DONE' });

            const [evidence, ...more] = await evidenceNamed('Backup report');
            expect(more).toEqual([]);
            expect(evidence).toMatchObject({
                type: 'FILE', status: 'DRAFT', folder: 'Q4', fileName: 'report.pdf', fileSize: bytes.length,
                fileRecord: { sha256: sha256(bytes), sizeBytes: bytes.length, mimeType: 'application/pdf', storageProvider: storeName, status: 'STORED', uploadedByUserId: ctx.userId },
            });
            expect(await prisma.evidenceControlLink.count({ where: { evidenceId: evidence.id, controlId } })).toBe(1);
            expect((await audits(evidence.id)).map((a) => [a.action, a.userId])).toContainEqual(['EVIDENCE_FILE_UPLOADED', ctx.userId]);
            expect(sha256(await store.bytesOf(evidence.fileRecord!.pathKey))).toBe(sha256(bytes));

            expect(await getStoredUpload(ctx, door, upload.id)).toMatchObject({ status: 'DONE', result: { recordId: evidence.id, kind: 'CREATED' }, failure: null });
            expect((await row(upload.id)).storeClearedAt).not.toBeNull();
            expect(await pieces(upload)).toBe(false);
        });

        it('is kept until the date chosen beside it, by a person who may set one', async () => {
            const ctx = await person();
            const retentionUntil = '2031-05-01T00:00:00.000Z';
            await finish(await sent(ctx, freshBytes(1000), { details: { title: 'Kept', retentionUntil } }));
            const [evidence] = await evidenceNamed('Kept');
            expect(evidence).toMatchObject({ retentionUntil: new Date(retentionUntil), retentionPolicy: 'FIXED_DATE' });

            // The retention route takes `evidence.edit`, and so does this.
            const uploader = { ...ctx, appPermissions: { ...ctx.appPermissions, evidence: { ...ctx.appPermissions.evidence, edit: false } } };
            await expect(start(uploader, freshBytes(10), { details: { title: 'Not kept', retentionUntil } })).rejects.toMatchObject({ status: 403 });
            await expect(start(uploader, freshBytes(10), { details: { title: 'Not kept' } })).resolves.toMatchObject({ status: 'OPEN' });
        });

        it("is a control's evidence", async () => {
            const { id: controlId } = await control();
            const upload = await sent(await person(), freshBytes(1000), { purpose: 'CONTROL_EVIDENCE', targetId: controlId, details: { title: 'For the control' } });
            await finish(upload);
            const [evidence] = await evidenceNamed('For the control');
            expect(await prisma.evidenceControlLink.count({ where: { evidenceId: evidence.id, controlId } })).toBe(1);
        });

        it('is the next version of the evidence it replaces, which goes back to review', async () => {
            const ctx = await person();
            const before = await uploadEvidenceFile(ctx, new File([new Uint8Array(freshBytes(100))], 'v1.pdf', { type: 'application/pdf' }), { title: 'Versioned' });
            await prisma.evidence.update({ where: { id: before.id }, data: { status: 'APPROVED' } });
            const [sentInPieces, sentWhole, last] = [freshBytes(1000), freshBytes(2000), freshBytes(3000)];
            const replaceWhole = (bytes: Buffer) => replaceEvidenceFile(ctx, before.id, new File([new Uint8Array(bytes)], 'v.pdf', { type: 'application/pdf' }));
            const upload = await sent(ctx, sentInPieces, { purpose: 'EVIDENCE_REPLACEMENT', targetId: before.id });
            // It is finished while an ordinary replacement is on its way to the store.
            const write = getStorageProvider().write.bind(getStorageProvider());
            jest.spyOn(provider(), 'write').mockImplementationOnce(async (...args) => {
                const written = await write(...args);
                expect(await finish(upload)).toEqual({ outcome: 'DONE' });
                return written;
            });
            await replaceWhole(sentWhole);
            const [evidence] = await evidenceNamed('Versioned');
            expect(evidence).toMatchObject({ id: before.id, status: 'SUBMITTED', fileVersion: 3 });
            const chain: string[] = [];
            const walk = async () => {
                chain.length = 0;
                for (let id = (await evidenceNamed('Versioned'))[0].fileRecordId; id;) {
                    const file = await prisma.fileRecord.findUniqueOrThrow({ where: { id } });
                    chain.push(file.sha256);
                    id = file.previousFileRecordId;
                }
                return chain;
            };
            expect(await walk()).toEqual([sha256(sentWhole), sha256(sentInPieces), before.fileRecord.sha256]);

            // Two at the same moment: neither may take the version the other makes.
            const next = await sent(ctx, last, { purpose: 'EVIDENCE_REPLACEMENT', targetId: before.id });
            await Promise.all([finish(next), replaceWhole(freshBytes(500))]);
            expect((await evidenceNamed('Versioned'))[0].fileVersion).toBe(5);
            expect(await walk()).toHaveLength(5);
            expect((await audits(before.id)).filter((a) => a.action === 'EVIDENCE_FILE_REPLACED')).toHaveLength(4);
        });

        it("is a NIS2 external assessment's file, and the text of it is asked for", async () => {
            const { id: assessmentId } = await createNis2ExternalAssessment(owner, { title: 'Client' });
            const bytes = freshBytes(3000);
            const target = { purpose: 'NIS2_EXTERNAL_FILE', targetId: assessmentId } as const;
            await finish(await sent(owner, bytes, target));
            const again = await sent(owner, bytes, target);
            await finish(again);
            const files = await prisma.nis2ExternalAssessmentFile.findMany({ where: { assessmentId } });
            expect(files).toHaveLength(1);
            expect(queued).toHaveBeenCalledWith('nis2-external-extract', expect.objectContaining({ fileId: files[0].id }));
            expect(await row(again.id)).toMatchObject({ resultKind: 'DUPLICATE', resultRecordId: files[0].id });
            expect(await store.has((await row(again.id)).pathKey)).toBe(false);

            await expect(start(await person(), bytes, target)).rejects.toMatchObject({ status: 403 });
            await expect(start(owner, bytes, { ...target, fileName: 'all.zip', mimeType: 'application/zip' })).rejects.toThrow('FILE_TYPE_NOT_ALLOWED');
            await prisma.nis2ExternalAssessment.update({ where: { id: assessmentId }, data: { status: 'COMPLETED' } }).catch(() => undefined);
        });

        it('shares the stored file of the same bytes, and keeps no second copy', async () => {
            const ctx = await person();
            const bytes = freshBytes(5000);
            const first = await uploadEvidenceFile(ctx, new File([new Uint8Array(bytes)], 'a.pdf', { type: 'application/pdf' }), { title: 'First' });
            const upload = await sent(ctx, bytes, { details: { title: 'Second' } });
            await finish(upload);
            const [second] = await evidenceNamed('Second');
            expect(second.fileRecordId).toBe(first.fileRecord.id);
            expect((await audits(second.id)).map((a) => a.action)).toContain('FILE_DEDUP_REUSED');
            const ended = await row(upload.id);
            expect(await store.has(ended.pathKey)).toBe(false);
            expect(ended.storeClearedAt).not.toBeNull();
            expect(await store.has((await prisma.fileRecord.findUniqueOrThrow({ where: { id: first.fileRecord.id } })).pathKey)).toBe(true);
        });
    });

    describe('sending', () => {
        it('goes on after a lost connection from the parts the store holds', async () => {
            const ctx = await person();
            const bytes = freshBytes(17 * MIB);
            const upload = await start(ctx, bytes, { details: { title: 'Resumed' } });
            await sendParts(ctx, upload, bytes, [2]);

            // A new page: it finds the upload again, and learns what is missing.
            expect((await listStoredUploads(ctx, door)).map((u) => u.id)).toEqual([upload.id]);
            expect((await getStoredUpload(ctx, door, upload.id)).sentParts).toEqual([2]);
            await expect(completeStoredUpload(ctx, door, upload.id)).rejects.toMatchObject({ status: 409, details: { reason: 'UPLOAD_PARTS_MISSING', missingParts: [1, 3] } });
            expect((await row(upload.id)).status).toBe('OPEN');

            await sendParts(ctx, upload, bytes, [1, 3]);
            await completeStoredUpload(ctx, door, upload.id);
            await finish(upload);
            expect((await evidenceNamed('Resumed'))[0].fileRecord!.sha256).toBe(sha256(bytes));
        });

        it('takes a part, the finish and the job as often as they come, and records once', async () => {
            const ctx = await person();
            const bytes = freshBytes(9 * MIB);
            const upload = await start(ctx, bytes, { details: { title: 'Repeated' } });
            await sendParts(ctx, upload, bytes);
            await sendParts(ctx, upload, bytes, [1]);
            const answers = await Promise.all([1, 2, 3].map(() => completeStoredUpload(ctx, door, upload.id)));
            expect(answers.map((a) => a.status)).toEqual(['RECEIVED', 'RECEIVED', 'RECEIVED']);
            await Promise.all([finish(upload), finish(upload)]);
            await finish(upload);
            expect((await completeStoredUpload(ctx, door, upload.id)).status).toBe('DONE');
            const recorded = await evidenceNamed('Repeated');
            expect(recorded).toHaveLength(1);
            expect(await store.has(recorded[0].fileRecord!.pathKey)).toBe(true);
            expect(await prisma.fileRecord.count({ where: { tenantId: A.id, sha256: sha256(bytes) } })).toBe(1);
        });

        it('keeps no part of another length than its own', async () => {
            const ctx = await person();
            const bytes = freshBytes(9 * MIB);
            const upload = await start(ctx, bytes);
            const [address] = await addressUploadParts(ctx, door, upload.id, [2]);
            expect(address.sizeBytes).toBe(MIB);
            await expect(sendTo(ctx, upload.id, address, bytes.subarray(0, MIB - 1))).rejects.toThrow(storeName === 's3' ? '403' : 'declared length');
            await expect(sendTo(ctx, upload.id, address, bytes.subarray(0, MIB + 1))).rejects.toThrow(storeName === 's3' ? '403' : 'declared length');
            expect((await getStoredUpload(ctx, door, upload.id)).sentParts).toEqual([]);
            await expect(addressUploadParts(ctx, door, upload.id, [3])).rejects.toMatchObject({ details: { reason: 'NO_SUCH_PART' } });
            await cancelStoredUpload(ctx, door, upload.id);
        });

        it('refuses and deletes a file the store has at another size than declared', async () => {
            const ctx = await person();
            const upload = await sent(ctx, freshBytes(1000));
            jest.spyOn(provider(), 'head').mockResolvedValueOnce({ sizeBytes: 999 });
            expect(await finish(upload)).toEqual({ outcome: 'FAILED', failureCode: 'SIZE_MISMATCH' });
            expect(await store.has((await row(upload.id)).pathKey)).toBe(false);
            const view = await getStoredUpload(ctx, door, upload.id);
            expect(view.failure).toEqual({ code: 'SIZE_MISMATCH', message: expect.stringContaining('not the size') });
        });

        it('stops, and the pieces go', async () => {
            const ctx = await person();
            const bytes = freshBytes(9 * MIB);
            const upload = await start(ctx, bytes);
            await sendParts(ctx, upload, bytes, [1]);
            expect(await pieces(upload)).toBe(true);
            expect((await cancelStoredUpload(ctx, door, upload.id)).status).toBe('CANCELLED');
            expect((await cancelStoredUpload(ctx, door, upload.id)).status).toBe('CANCELLED');
            expect(await pieces(upload)).toBe(false);
            await expect(sendParts(ctx, upload, bytes, [2])).rejects.toMatchObject({ details: { reason: 'UPLOAD_NOT_OPEN' } });
            await expect(completeStoredUpload(ctx, door, upload.id)).rejects.toMatchObject({ details: { reason: 'UPLOAD_NOT_OPEN' } });

            const received = await sent(ctx, freshBytes(10));
            await expect(cancelStoredUpload(ctx, door, received.id)).rejects.toMatchObject({ details: { reason: 'UPLOAD_ALREADY_RECEIVED' } });
        });

        if (storeName === 's3') {
            it('sends no part through the API when the files are in a bucket', async () => {
                const ctx = await person();
                const upload = await start(ctx, freshBytes(10));
                const [{ url }] = await addressUploadParts(ctx, door, upload.id, [1]);
                expect(new URL(url).searchParams.get('X-Amz-Expires')).toBe('900');
                await expect(receiveUploadPart(ctx, door, upload.id, 1, Readable.from([]))).rejects.toMatchObject({ details: { reason: 'PARTS_GO_TO_STORE' } });
            });

            it('reads every page of the parts the bucket lists', async () => {
                const ctx = await person();
                const bytes = freshBytes(25 * MIB);
                const upload = await start(ctx, bytes);
                await sendParts(ctx, upload, bytes);
                store.bucket!.partsPerPage = 2;
                expect((await getStoredUpload(ctx, door, upload.id)).sentParts).toEqual([1, 2, 3, 4]);
                store.bucket!.partsPerPage = 1000;
            });
        }
    });

    describe('who may', () => {
        it("answers nobody but the person who sends it, in this workspace or another", async () => {
            const ctx = await person();
            const bytes = freshBytes(100);
            const upload = await start(ctx, bytes);
            const others = [await person('ADMIN'), await B.member(`b${(people += 1)}`, 'OWNER'), { ...ctx, tenantId: B.id, tenantSlug: B.id }];
            for (const other of others) {
                for (const act of [
                    () => getStoredUpload(other, door, upload.id), () => addressUploadParts(other, door, upload.id, [1]), () => completeStoredUpload(other, door, upload.id),
                    () => cancelStoredUpload(other, door, upload.id), () => receiveUploadPart(other, door, upload.id, 1, Readable.from([bytes])),
                ]) await expect(act()).rejects.toMatchObject({ status: 404 });
                expect(await listStoredUploads(other, door)).toEqual([]);
            }
            const seen = await runInTenantContext(others[1], (db) => db.storedUpload.findMany({ where: { id: upload.id } }));
            expect(seen).toEqual([]);
            expect((await row(upload.id)).status).toBe('OPEN');
        });

        it('is a person, not an API key', async () => {
            const ctx = { ...(await person()), apiKeyId: 'key' };
            await expect(start(ctx, freshBytes(10))).rejects.toMatchObject({ status: 403, details: { reason: 'NOT_A_PERSON' } });
        });

        it('asks the permission and the target at every request', async () => {
            const ctx = await person();
            const reader = { ...ctx, ...pick(await person('READER')) };
            await expect(start(reader, freshBytes(10))).rejects.toMatchObject({ status: 403 });
            await expect(start(ctx, freshBytes(10), { purpose: 'CONTROL_EVIDENCE', targetId: 'no-such-control' })).rejects.toThrow('INVALID_CONTROL');

            const bytes = freshBytes(100);
            const upload = await start(ctx, bytes);
            await sendParts(ctx, upload, bytes);
            for (const act of [
                () => getStoredUpload(reader, door, upload.id), () => addressUploadParts(reader, door, upload.id, [1]), () => completeStoredUpload(reader, door, upload.id),
            ]) await expect(act()).rejects.toMatchObject({ status: 403 });
            expect((await row(upload.id)).status).toBe('OPEN');
            // Stopping one's own upload takes nothing.
            expect((await cancelStoredUpload(reader, door, upload.id)).status).toBe('CANCELLED');
        });

        it.each([
            ['who left', { status: 'DEACTIVATED' as const }, 'UPLOADER_LEFT'],
            ['who lost the permission', { role: 'READER' as const }, 'NOT_PERMITTED'],
        ])('records nothing for a person %s before the job ran', async (_label, change, failureCode) => {
            const ctx = await person();
            const upload = await sent(ctx, freshBytes(100), { details: { title: `Late ${failureCode}` } });
            await prisma.tenantMembership.updateMany({ where: { tenantId: A.id, userId: ctx.userId }, data: change });
            expect(await finish(upload)).toEqual({ outcome: 'FAILED', failureCode });
            expect(await evidenceNamed(`Late ${failureCode}`)).toEqual([]);
            expect(await store.has((await row(upload.id)).pathKey)).toBe(false);
            expect(await pieces(upload)).toBe(false);
        });

        it('records nothing for a person who lost the permission while the file was read', async () => {
            const ctx = await person();
            const upload = await sent(ctx, freshBytes(100), { details: { title: 'Lost meanwhile' } });
            const read = getStorageProvider().readStream.bind(getStorageProvider());
            jest.spyOn(provider(), 'readStream').mockImplementationOnce((key) => {
                const change = prisma.tenantMembership.updateMany({ where: { tenantId: A.id, userId: ctx.userId }, data: { role: 'READER' } });
                return Readable.from((async function* () { await change; yield* read(key); })());
            });
            expect(await finish(upload)).toEqual({ outcome: 'FAILED', failureCode: 'NOT_PERMITTED' });
            expect(await evidenceNamed('Lost meanwhile')).toEqual([]);
        });

        it('records nothing for a target that went away', async () => {
            const { id: controlId } = await control();
            const upload = await sent(await person(), freshBytes(100), { purpose: 'CONTROL_EVIDENCE', targetId: controlId });
            await prisma.control.delete({ where: { id: controlId } });
            expect(await finish(upload)).toEqual({ outcome: 'FAILED', failureCode: 'TARGET_GONE' });
        });

        it('refuses bytes that were found infected before', async () => {
            const ctx = await person();
            const bytes = freshBytes(100);
            const infected = await uploadEvidenceFile(ctx, new File([new Uint8Array(bytes)], 'x.pdf', { type: 'application/pdf' }), {});
            await prisma.fileRecord.update({ where: { id: infected.fileRecord.id }, data: { scanStatus: 'INFECTED' } });
            const upload = await sent(ctx, bytes);
            expect(await finish(upload)).toEqual({ outcome: 'FAILED', failureCode: 'FILE_INFECTED' });
            expect((await audits(infected.fileRecord.id)).map((a) => a.action)).toContain('FILE_QUARANTINED');
            expect(await store.has((await row(upload.id)).pathKey)).toBe(false);
        });
    });

    describe('the finishing job', () => {
        const DIES: ReadonlyArray<[string, () => void]> = [
            ['joining the parts', () => {
                const join = getStorageProvider().joinParts.bind(getStorageProvider());
                jest.spyOn(provider(), 'joinParts').mockImplementationOnce(async (...args) => { await join(...args); throw new Error('died'); });
            }],
            ['reading the file', () => { jest.spyOn(provider(), 'readStream').mockImplementationOnce(() => Readable.from((async function* () { yield Buffer.from('x'); throw new Error('died'); })())); }],
        ];

        it.each(DIES)('goes on after dying while %s', async (_label, die) => {
            const ctx = await person();
            const bytes = freshBytes(9 * MIB);
            const title = `Survived ${_label}`;
            const upload = await sent(ctx, bytes, { details: { title } });
            die();
            await expect(finish(upload)).rejects.toThrow('died');
            expect(await row(upload.id)).toMatchObject({ status: 'RECEIVED', failureCode: null });
            expect(await finish(upload)).toEqual({ outcome: 'DONE' });
            const recorded = await evidenceNamed(title);
            expect(recorded.map((e) => e.fileRecord!.sha256)).toEqual([sha256(bytes)]);
        });

        it('goes on after the record was refused by the database, with nothing half written', async () => {
            const upload = await sent(await person(), freshBytes(100), { details: { title: 'Rolled back' } });
            await prisma.$executeRawUnsafe(`CREATE FUNCTION pieces_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused for the test'; END $$`);
            await prisma.$executeRawUnsafe(`CREATE TRIGGER pieces_refuse BEFORE UPDATE ON "StoredUpload" FOR EACH ROW WHEN (NEW."status" = 'DONE' AND NEW."tenantId" = '${A.id}') EXECUTE FUNCTION pieces_refuse()`);
            await expect(finish(upload)).rejects.toThrow();
            await prisma.$executeRawUnsafe('DROP FUNCTION pieces_refuse() CASCADE');
            expect(await evidenceNamed('Rolled back')).toEqual([]);
            expect(await finish(upload)).toEqual({ outcome: 'DONE' });
            const [evidence, ...more] = await evidenceNamed('Rolled back');
            expect(more).toEqual([]);
            expect(await store.has(evidence.fileRecord!.pathKey)).toBe(true);
        });

        it('does what follows the record when it died right after it', async () => {
            const ctx = await person();
            const { id: assessmentId } = await createNis2ExternalAssessment(owner, { title: 'Late' });
            const upload = await sent(owner, freshBytes(100), { purpose: 'NIS2_EXTERNAL_FILE', targetId: assessmentId });
            await finish(upload);
            queued.mockClear();
            expect(await finish(upload)).toEqual({ outcome: 'DONE' });
            expect(queued).toHaveBeenCalledWith('nis2-external-extract', expect.anything());
            expect(await prisma.nis2ExternalAssessmentFile.count({ where: { assessmentId } })).toBe(1);
            expect(ctx.userId).not.toBe(owner.userId);
        });

        it('says so when the store lost the pieces', async () => {
            const upload = await sent(await person(), freshBytes(100));
            const { pathKey, storeUploadRef } = await row(upload.id);
            await getStorageProvider().dropParts({ pathKey, ref: storeUploadRef! });
            expect(await finish(upload)).toEqual({ outcome: 'FAILED', failureCode: 'PARTS_LOST' });
        });

        it('reads a very large file without holding it', async () => {
            const GIB = 1024 * MIB;
            const ctx = await person();
            const bytes = freshBytes(1);
            const upload = await start(ctx, { length: GIB } as Buffer);
            const { pathKey, storeUploadRef } = await row(upload.id);
            const peak = watchMemory();
            if (store.bucket) {
                // The stand-in would hold the parts itself, so the object is there already and the bucket serves it.
                await getStorageProvider().dropParts({ pathKey, ref: storeUploadRef! });
                store.bucket.objects.set(pathKey, { size: GIB });
            } else {
                const piece = Buffer.alloc(MIB, bytes);
                for (let n = 1; n <= upload.partCount; n++) {
                    await receiveUploadPart(ctx, door, upload.id, n, Readable.from((function* () { for (let i = 0; i < 8; i++) yield piece; })()));
                }
            }
            if (store.bucket) await prisma.storedUpload.update({ where: { id: upload.id }, data: { status: 'RECEIVED', receivedAt: new Date() } });
            else await completeStoredUpload(ctx, door, upload.id);
            expect(await finish(upload)).toEqual({ outcome: 'DONE' });
            // Garbage not yet collected counts too (227 MiB on a CI shard), so the bound is the
            // file's own size halved: a file held whole would be above it at once.
            expect(peak()).toBeLessThan(GIB / 2);
            expect((await prisma.fileRecord.findFirstOrThrow({ where: { pathKey } })).sizeBytes).toBe(GIB);
        });
    });

    describe('bounds', () => {
        it('lets one person have three unfinished uploads, however fast they start', async () => {
            const ctx = await person();
            const started = await Promise.allSettled(Array.from({ length: 6 }, () => start(ctx, freshBytes(10))));
            const refused = started.flatMap((s) => (s.status === 'rejected' ? [s.reason.details.reason] : []));
            expect(refused).toEqual(['TOO_MANY_OPEN_UPLOADS', 'TOO_MANY_OPEN_UPLOADS', 'TOO_MANY_OPEN_UPLOADS']);
            const [first] = await listStoredUploads(ctx, door);
            await cancelStoredUpload(ctx, door, first.id);
            await start(ctx, freshBytes(10));
        });

        it('lets one workspace have twenty', async () => {
            for (;;) {
                const open = await prisma.storedUpload.count({ where: { tenantId: A.id, status: { in: ['OPEN', 'RECEIVED'] } } });
                if (open >= 20) break;
                const ctx = await person();
                for (let i = 0; i < Math.min(3, 20 - open); i++) await start(ctx, freshBytes(10));
            }
            await expect(start(await person(), freshBytes(10))).rejects.toMatchObject({ details: { reason: 'WORKSPACE_TOO_MANY_OPEN_UPLOADS' } });
            await start(await B.member(`b${(people += 1)}`), freshBytes(10));
        });

        it('counts a file that waits to be finished as unfinished', async () => {
            const ctx = await B.member(`b${(people += 1)}`);
            for (let i = 0; i < 3; i++) await sent(ctx, freshBytes(10));
            await expect(start(ctx, freshBytes(10))).rejects.toMatchObject({ details: { reason: 'TOO_MANY_OPEN_UPLOADS' } });
            const [next] = await listStoredUploads(ctx, door);
            await finishStoredUpload({ tenantId: B.id, uploadId: next.id });
            await start(ctx, freshBytes(10));
        });

        it('ends an upload nobody sent anything to for 48 hours, and removes its pieces', async () => {
            const [waiting] = await prisma.storedUpload.findMany({ where: { tenantId: A.id, status: 'OPEN' } });
            const open = await prisma.storedUpload.count({ where: { tenantId: A.id, status: 'OPEN' } });
            const ctx = { ...owner, userId: waiting.uploadedByUserId! };
            expect(waiting.expiresAt.getTime() - Date.now()).toBeGreaterThan(47 * 3_600_000);
            await prisma.storedUpload.updateMany({ where: { tenantId: A.id, status: 'OPEN' }, data: { expiresAt: new Date(Date.now() - 1000) } });
            // Past its time before any sweep has run.
            await expect(addressUploadParts(ctx, door, waiting.id, [1])).rejects.toMatchObject({ details: { reason: 'UPLOAD_NOT_OPEN' } });
            expect(await listStoredUploads(ctx, door)).toEqual([]);

            const swept = await sweepStoredUploads({ tenantId: A.id });
            expect(swept).toMatchObject({ expired: open, notCleared: 0 });
            expect(await row(waiting.id)).toMatchObject({ status: 'EXPIRED' });
            expect(await pieces(waiting)).toBe(false);
        });
    });

    describe('taking turns', () => {
        const holds: Array<() => void> = [];
        afterEach(() => holds.splice(0).forEach((go) => go()));

        /** Hold a finishing job inside its reading of the file until told to go on, or until the test ends. */
        function holdReading() {
            const read = getStorageProvider().readStream.bind(getStorageProvider());
            let go = () => {};
            const gate = new Promise<void>((resolve) => { go = resolve; });
            holds.push(() => go());
            let begun = () => {};
            const reading = new Promise<void>((resolve) => { begun = resolve; });
            jest.spyOn(provider(), 'readStream').mockImplementationOnce((key) => Readable.from((async function* () { begun(); await gate; yield* read(key); })()));
            return { reading, go };
        }

        it('reads one file of a workspace and two in all at a time, and sends the others back', async () => {
            const C = await openWorkspace(prisma, `${TAG}-c-${randomUUID().slice(0, 4)}`);
            opened.push(C.id);
            const seal = async (space: Workspace) => {
                const ctx = await space.member(`t${(people += 1)}`);
                return { tenantId: space.id, uploadId: (await sent(ctx, freshBytes(100))).id };
            };
            const [a1, a2, b1, c1] = [await seal(A), await seal(A), await seal(B), await seal(C)];
            const first = holdReading();
            const runA = finishStoredUpload(a1);
            await Promise.race([first.reading, runA]);
            const waits = { outcome: 'WAITING', waitMs: expect.any(Number) };
            expect(await finishStoredUpload(a2)).toEqual(waits);
            // The same one, asked twice.
            expect(await finishStoredUpload(a1)).toEqual(waits);
            const second = holdReading();
            const runB = finishStoredUpload(b1);
            await Promise.race([second.reading, runB]);
            const refused = await finishStoredUpload(c1);
            expect(refused).toEqual(waits);
            expect(refused.waitMs).toBeGreaterThanOrEqual(30_000);
            // Nothing of a waiting one is touched, and the sweep gives up none that is being read.
            expect(await row(c1.uploadId)).toMatchObject({ status: 'RECEIVED', finishingUntil: null });
            const late = new Date(Date.now() + 8 * 24 * 3_600_000);
            await prisma.storedUpload.update({ where: { id: b1.uploadId }, data: { finishingUntil: new Date(late.getTime() + 60_000) } });
            await sweepStoredUploads({ tenantId: B.id, now: late });
            expect((await row(b1.uploadId)).status).toBe('RECEIVED');

            first.go();
            second.go();
            expect(await Promise.all([runA, runB])).toEqual([{ outcome: 'DONE' }, { outcome: 'DONE' }]);
            expect(await finishStoredUpload(a2)).toEqual({ outcome: 'DONE' });
            expect(await finishStoredUpload(c1)).toEqual({ outcome: 'DONE' });
        });

        it('gives the turn back after a fault, and takes the turn of a job that died', async () => {
            const upload = await sent(await person(), freshBytes(100));
            jest.spyOn(provider(), 'head').mockRejectedValueOnce(new Error('the store is away'));
            await expect(finish(upload)).rejects.toThrow('the store is away');
            expect(await row(upload.id)).toMatchObject({ status: 'RECEIVED', finishingUntil: null });
            await prisma.storedUpload.update({ where: { id: upload.id }, data: { finishingUntil: new Date(Date.now() + 60_000) } });
            expect((await finish(upload)).outcome).toBe('WAITING');
            await prisma.storedUpload.update({ where: { id: upload.id }, data: { finishingUntil: new Date(Date.now() - 1) } });
            expect(await finish(upload)).toEqual({ outcome: 'DONE' });
        });

        it('keeps the turn for as long as the file takes', async () => {
            const upload = await sent(await person(), freshBytes(100));
            const every = jest.spyOn(global, 'setInterval');
            const held = holdReading();
            const run = finish(upload);
            await Promise.race([held.reading, run]);
            const renew = every.mock.calls.find(([, ms]) => ms === 30_000)![0] as () => void;
            const before = (await row(upload.id)).finishingUntil!;
            expect(before.getTime()).toBeGreaterThan(Date.now() + 90_000);
            await new Promise((resolve) => setTimeout(resolve, 5));
            renew();
            for (let i = 0; i < 100 && (await row(upload.id)).finishingUntil!.getTime() === before.getTime(); i++) await new Promise((resolve) => setTimeout(resolve, 20));
            expect((await row(upload.id)).finishingUntil!.getTime()).toBeGreaterThan(before.getTime());
            held.go();
            expect(await run).toEqual({ outcome: 'DONE' });
        });
    });

    describe('when the sender is erased', () => {
        const erase = async (ctx: RequestContext) => {
            await prisma.tenantMembership.deleteMany({ where: { userId: ctx.userId } });
            await eraseUser(ctx.userId);
        };

        it('removes what they were sending from the store, and the rows', async () => {
            const ctx = await person();
            const bytes = freshBytes(9 * MIB);
            const open = await start(ctx, bytes);
            await sendParts(ctx, open, bytes);
            const sealed = await sent(ctx, bytes);
            const refs = [(await row(open.id)).storeUploadRef!, (await row(sealed.id)).storeUploadRef!];
            await erase(ctx);
            expect(await Promise.all(refs.map((ref) => store.holdsPieces(ref)))).toEqual([false, false]);
            expect(await prisma.storedUpload.count({ where: { id: { in: [open.id, sealed.id] } } })).toBe(0);
        });

        it('keeps the row of bytes the store would not let go, and comes back for them', async () => {
            const ctx = await person();
            const bytes = freshBytes(100);
            const upload = await start(ctx, bytes);
            await sendParts(ctx, upload, bytes);
            const { storeUploadRef: ref } = await row(upload.id);
            jest.spyOn(provider(), 'dropParts').mockRejectedValueOnce(new Error('the store is away'));
            await erase(ctx);
            expect(await row(upload.id)).toMatchObject({ uploadedByUserId: null, status: 'FAILED', failureCode: 'UPLOADER_LEFT', storeClearedAt: null });
            expect(await store.holdsPieces(ref!)).toBe(true);
            expect(await sweepStoredUploads({ tenantId: A.id })).toMatchObject({ cleared: 1, notCleared: 0 });
            expect(await store.holdsPieces(ref!)).toBe(false);
            expect(await prisma.storedUpload.findUnique({ where: { id: upload.id } })).toBeNull();
        });
    });

    describe('when the start is cut short', () => {
        const begin = () => {
            const refs: string[] = [];
            const startParts = getStorageProvider().startParts.bind(getStorageProvider());
            return { refs, spy: (after: (ref: string) => Promise<void>) => jest.spyOn(provider(), 'startParts').mockImplementationOnce(async (...args) => {
                const ref = await startParts(...args);
                refs.push(ref);
                await after(ref);
                return ref;
            }) };
        };

        it('leaves nothing at the store when its reference could not be saved', async () => {
            const ctx = await person();
            const { refs, spy } = begin();
            // The save of the reference is refused, once.
            spy(async () => { await prisma.$executeRawUnsafe(`CREATE FUNCTION pieces_ref_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused for the test'; END $$`);
                await prisma.$executeRawUnsafe(`CREATE TRIGGER pieces_ref_refuse BEFORE UPDATE ON "StoredUpload" FOR EACH ROW WHEN (NEW."status" = 'OPEN' AND NEW."storeUploadRef" IS NOT NULL AND NEW."tenantId" = '${A.id}') EXECUTE FUNCTION pieces_ref_refuse()`); });
            await expect(start(ctx, freshBytes(100))).rejects.toMatchObject({ details: { reason: 'STORE_UNAVAILABLE' } });
            await prisma.$executeRawUnsafe('DROP FUNCTION pieces_ref_refuse() CASCADE');
            expect(await store.holdsPieces(refs[0])).toBe(false);
            const [failed] = await prisma.storedUpload.findMany({ where: { uploadedByUserId: ctx.userId } });
            // Named on the row too, so a store that was away is asked again.
            expect(failed).toMatchObject({ status: 'FAILED', storeUploadRef: refs[0] });
            expect(failed.storeClearedAt).not.toBeNull();
        });

        it('leaves nothing at the store when it was cancelled meanwhile', async () => {
            const ctx = await person();
            const { refs, spy } = begin();
            spy(async () => {
                const [mine] = await prisma.storedUpload.findMany({ where: { uploadedByUserId: ctx.userId } });
                await cancelStoredUpload(ctx, door, mine.id);
            });
            await expect(start(ctx, freshBytes(100))).rejects.toMatchObject({ details: { reason: 'UPLOAD_NOT_OPEN' } });
            expect(await store.holdsPieces(refs[0])).toBe(false);
        });
    });

    describe('the daily sweep', () => {
        it('asks again for a file whose job never ran, and ends it after a week', async () => {
            const ctx = await person();
            queued.mockRejectedValueOnce(new Error('the queue is away'));
            const upload = await sent(ctx, freshBytes(100));
            expect(upload.status).toBe('RECEIVED');
            queued.mockClear();
            await sweepStoredUploads({ tenantId: A.id });
            expect(queued).not.toHaveBeenCalled();
            expect(await sweepStoredUploads({ tenantId: A.id, now: new Date(Date.now() + 2 * 3_600_000) })).toMatchObject({ askedAgain: expect.any(Number), givenUp: 0 });
            expect(queued).toHaveBeenCalledWith('stored-upload-finish', { tenantId: A.id, uploadId: upload.id }, expect.anything());
            await sweepStoredUploads({ tenantId: A.id, now: new Date(Date.now() + 8 * 24 * 3_600_000) });
            expect((await getStoredUpload(ctx, door, upload.id)).failure?.code).toBe('FINISHING_FAILED');
        });

        it('one upload that cannot be ended, or read, holds back no other', async () => {
            const ctx = await person();
            queued.mockRejectedValue(new Error('the queue is away'));
            const [stuck, unread, plain] = [await sent(ctx, freshBytes(100)), await sent(ctx, freshBytes(100), { details: { folder: 'x' } }), await sent(ctx, freshBytes(100))];
            queued.mockReset();
            await prisma.$executeRaw`UPDATE "StoredUpload" SET "uploadDetails" = 'v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' WHERE "id" = ${unread.id}`;
            await prisma.$executeRawUnsafe(`CREATE FUNCTION pieces_end_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused for the test'; END $$`);
            await prisma.$executeRawUnsafe(`CREATE TRIGGER pieces_end_refuse BEFORE UPDATE ON "StoredUpload" FOR EACH ROW WHEN (NEW."id" = '${stuck.id}') EXECUTE FUNCTION pieces_end_refuse()`);
            try {
                await sweepStoredUploads({ tenantId: A.id, now: new Date(Date.now() + 8 * 24 * 3_600_000) });
            } finally {
                await prisma.$executeRawUnsafe('DROP FUNCTION pieces_end_refuse() CASCADE');
            }
            const ended = await prisma.storedUpload.findMany({ where: { id: { in: [stuck.id, unread.id, plain.id] } }, orderBy: { receivedAt: 'asc' }, select: { status: true } });
            expect(ended.map((one) => one.status)).toEqual(['RECEIVED', 'FAILED', 'FAILED']);
        });

        it('ends and clears an upload whose details no longer decrypt, and the ones beside it', async () => {
            const ctx = await person();
            const [broken, beside] = [await start(ctx, freshBytes(100), { details: { title: 'a' } }), await start(ctx, freshBytes(100))];
            const arrived = await sent(ctx, freshBytes(100), { details: { title: 'b' } });
            await prisma.$executeRaw`UPDATE "StoredUpload" SET "uploadDetails" = ${`v1:${Buffer.alloc(60, 7).toString('base64')}`} WHERE "id" IN (${broken.id}, ${arrived.id})`;
            await prisma.storedUpload.updateMany({ where: { id: { in: [broken.id, beside.id] } }, data: { expiresAt: new Date(0) } });
            await expect(appPrisma.storedUpload.findUnique({ where: { id: broken.id } })).rejects.toThrow();

            await sweepStoredUploads({ tenantId: A.id, now: new Date(Date.now() + 8 * 24 * 3_600_000) });
            const ended = await prisma.storedUpload.findMany({ where: { id: { in: [broken.id, beside.id, arrived.id] } }, select: { id: true, status: true, storeClearedAt: true } });
            expect(Object.fromEntries(ended.map((each) => [each.id, each.status]))).toEqual({ [broken.id]: 'EXPIRED', [beside.id]: 'EXPIRED', [arrived.id]: 'FAILED' });
            for (const each of ended) expect(each.storeClearedAt).not.toBeNull();
        });

        it('comes back for bytes the store would not let go, then forgets the row', async () => {
            const ctx = await person();
            const upload = await start(ctx, freshBytes(100));
            jest.spyOn(provider(), 'dropParts').mockRejectedValueOnce(new Error('the store is away'));
            await cancelStoredUpload(ctx, door, upload.id);
            expect((await row(upload.id)).storeClearedAt).toBeNull();
            expect(await sweepStoredUploads({ tenantId: A.id })).toMatchObject({ cleared: 1, notCleared: 0 });
            expect(await pieces(upload)).toBe(false);
            expect((await row(upload.id)).storeClearedAt).not.toBeNull();
            expect((await sweepStoredUploads({ tenantId: A.id, now: new Date(Date.now() + 31 * 24 * 3_600_000) })).rowsDeleted).toBeGreaterThan(0);
            expect(await prisma.storedUpload.findUnique({ where: { id: upload.id } })).toBeNull();
        });
    });
});

const pick = (ctx: RequestContext) => ({ role: ctx.role, permissions: ctx.permissions, appPermissions: ctx.appPermissions });

/** The growth of memory outside and inside the heap, at its highest since the call. */
function watchMemory(): () => number {
    const used = () => { const m = process.memoryUsage(); return m.arrayBuffers + m.heapUsed; };
    global.gc?.();
    const from = used();
    let highest = from;
    const timer = setInterval(() => { highest = Math.max(highest, used()); }, 20);
    return () => { clearInterval(timer); return highest - from; };
}
