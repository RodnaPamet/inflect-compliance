/**
 * Evidence of a check result (Islestone module A32d), against a real database as
 * `app_user`, with Platform's local store in a temporary directory, an answering
 * scanner and the job queue captured:
 *
 *   - an upload through the record's own tus routes, and that no upload and no
 *     file of a record is reached through another place's routes;
 *   - what evidence decides: a check that asks for it, a section signed only once
 *     its files are clean, and the hash a sign-off keeps;
 *   - who attaches, reads and removes it, and when nobody does: a signed section,
 *     an ended record, an archived project; the trigger holds the same for a
 *     writer that skips the usecases;
 *   - an upload that finishes after the section was signed;
 *   - a held file: its bell, its re-check's scope and "Allow this file";
 *   - the CHECKs, the deployment's switch and two-workspace isolation.
 *
 * Islestone's evidence cases of `tests/integration/checklist-records.test.ts` and
 * `checklist-evidence.test.ts` (sub-phase 4.5b; its owner decisions 477 and 539),
 * same licensor.
 */
import type { PrismaClient } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { NextRequest } from 'next/server';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-evidence-'));
// Platform's local store reads its root once, when it is loaded.
process.env.FILE_STORAGE_ROOT = path.join(ROOT, 'store');
process.env.PM_FILE_UPLOAD_STAGING_PATH = path.join(ROOT, 'staging');

const mockSession = jest.fn();
jest.mock('@/lib/auth', () => ({ __esModule: true, ...jest.requireActual('@/lib/auth'), getSessionOrThrow: (...a: unknown[]) => mockSession(...a) }));
jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: async () => ({ id: 'job' }) }));
const mockPublished: Array<Record<string, unknown>> = [];
jest.mock('@/lib/pm/live/publish', () => ({
    ...jest.requireActual('@/lib/pm/live/publish'),
    publishChangeNotices: async (_tenantId: string, notices: Array<Record<string, unknown>>) => {
        mockPublished.push(...notices);
        return true;
    },
}));

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { bellSubject } from '@/app-layer/domain/pm/bell-key';
import type { RequestContext } from '@/app-layer/types';
import { readAttachmentFile } from '@/app-layer/usecases/pm/attachment';
import { createChecklist } from '@/app-layer/usecases/pm/checklist';
import { evidenceUploadsOf, filesOfChecklistRecord, listCheckResultEvidence, removeCheckResultEvidence, startEvidenceUpload } from '@/app-layer/usecases/pm/checklist-evidence';
import { cancelChecklistRecord, completeChecklistRecord, getChecklistRecord, recordCheckResult, signChecklistRecordSection, startChecklistRecord } from '@/app-layer/usecases/pm/checklist-record';
import { allowHeldFile, recheckHeldFile } from '@/app-layer/usecases/pm/file-allow';
import { checkUpload } from '@/app-layer/usecases/pm/file-check';
import { finishUpload } from '@/app-layer/usecases/pm/file-upload';
import { listPmInbox } from '@/app-layer/usecases/pm/inbox';
import { setProjectArchived } from '@/app-layer/usecases/pm/project';
import { canonicalSectionResults } from '@/lib/pm/checklists/canonical';
import type { ChecklistRecordData } from '@/lib/pm/checklists/record-types';
import type { ChecklistData } from '@/lib/pm/checklists/types';
import { runInPmContext } from '@/lib/pm/db-context';
import { ATTACHMENT_ID_HEADER, EVIDENCE_PER_CHECK_RESULT } from '@/lib/pm/files/attachments';
import { stagedUploadPath } from '@/lib/pm/files/config';
import { resetScannerHealthForTests, type ScanVerdict } from '@/lib/pm/files/scanner';
import { resetTusServerForTests } from '@/lib/pm/files/tus';

import { prismaTestClient } from '../helpers/db';
import { checklistContent, makeChecklistWorld, type ChecklistWorld } from '../helpers/pm-checklist-world';
import { LocalClamd } from '../helpers/pm-files-clamd';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const APP = 'http://localhost:3000';
const ENV = ['PM_FILES', 'CLAMAV_HOST', 'STORAGE_PROVIDER', 'APP_URL', 'RATE_LIMIT_ENABLED'] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'latin1');
const PDF_HASH = createHash('sha256').update(PDF).digest('hex');
const CLEAN: ScanVerdict = { kind: 'CLEAN', engine: 'test' };
const FOUND: ScanVerdict = { kind: 'FOUND', engine: 'test', signature: 'Test.Signature' };

/** The error's `details.reason`, or its status and message. */
async function reasonOf(p: Promise<unknown>): Promise<string> {
    try {
        await p;
    } catch (err) {
        const e = err as { details?: { reason?: string }; status?: number; message?: string };
        return e.details?.reason ?? `${e.status ?? ''} ${e.message ?? ''}`.trim();
    }
    return 'no error';
}

describeFn('evidence of a PM check result', () => {
    const clamd = new LocalClamd();
    let world: ChecklistWorld;
    let checklist: ChecklistData;
    const member = () => world.member();
    const signer = () => world.as('mia');

    /** A started record of the checklist: "Outside" open and unsigned, "Inside" with one check that asks for evidence. */
    const start = async (): Promise<ChecklistRecordData> => {
        const inside = checklist.current.sections.find((s) => s.signOffRequired)!;
        return startChecklistRecord(member(), { checklistId: checklist.id, projectId: world.projectId, signers: { [inside.sectionKey]: signer().userId } });
    };
    const checkOf = (r: ChecklistRecordData, title: string) => r.sections.flatMap((s) => s.checks).find((c) => c.title === title)!;
    const inside = (r: ChecklistRecordData) => r.sections.find((s) => s.title === 'Inside')!;
    /** A started record with a Pass on the check that asks for evidence. */
    async function passed(): Promise<{ recordId: string; checkId: string; sectionId: string; resultId: string }> {
        const r = await start();
        const check = checkOf(r, 'Alarm set');
        const result = await recordCheckResult(member(), r.id, check.id, { value: 'PASSED' });
        return { recordId: r.id, checkId: check.id, sectionId: inside(r).id, resultId: result.result.id };
    }
    const system = () => buildTenantSystemJobContext({ tenantId: world.a, job: 'pm-file-check' });
    const begin = (at: { recordId: string; checkId: string }, ctx: RequestContext = member()) => startEvidenceUpload(ctx, { ...at, fileName: 'Снимка.pdf', byteCount: BigInt(PDF.length) });
    /** The last byte of a started upload. */
    async function arrive(uploadId: string, at: { recordId: string; checkId: string }): Promise<string | null> {
        fs.mkdirSync(path.dirname(stagedUploadPath(uploadId)), { recursive: true });
        fs.writeFileSync(stagedUploadPath(uploadId), PDF);
        return (await finishUpload(member(), uploadId, await evidenceUploadsOf(member(), at.recordId, at.checkId))).attachmentId;
    }
    const check = async (uploadId: string, verdict: ScanVerdict = CLEAN) => (await checkUpload(await system(), uploadId, { scanner: { scan: async () => verdict } })).outcome;
    /** A file of evidence, uploaded and checked: its attachment's id. */
    async function attached(at: { recordId: string; checkId: string }, verdict: ScanVerdict = CLEAN): Promise<string> {
        const { id } = await begin(at);
        const attachmentId = await arrive(id, at);
        await check(id, verdict);
        return attachmentId!;
    }
    const alarm = async (recordId: string) => checkOf(await getChecklistRecord(member(), recordId), 'Alarm set').result!;

    /** One request to a route of the record, as the signed-in person. */
    const signIn = (key: string, tenantId = world.a) => {
        mockSession.mockResolvedValue({ userId: world.users[key], tenantId, email: '', role: 'READER', membershipTenantIds: [tenantId], mfaPendingTenantIds: [] });
        return tenantId;
    };
    const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
    async function call(key: string, at: { recordId: string; checkId: string }, method: 'POST' | 'PATCH' | 'HEAD' | 'DELETE', uploadId: string | null, headers: Record<string, string> = {}, body?: Buffer): Promise<Response> {
        const tenantSlug = signIn(key);
        const req = new NextRequest(`${APP}/api/t/${tenantSlug}/pm/checklist-records/${at.recordId}/results/${at.checkId}/uploads${uploadId ? `/${uploadId}` : ''}`, {
            method,
            headers: { 'tus-resumable': '1.0.0', ...headers },
            ...(body ? { body: new Uint8Array(body) } : {}),
        });
        const params = { tenantSlug, recordId: at.recordId, checkId: at.checkId };
        if (!uploadId) return (await import('@/app/api/t/[tenantSlug]/pm/checklist-records/[recordId]/results/[checkId]/uploads/route')).POST(req, { params: Promise.resolve(params) });
        const route = await import('@/app/api/t/[tenantSlug]/pm/checklist-records/[recordId]/results/[checkId]/uploads/[uploadId]/route');
        return route[method as 'PATCH' | 'HEAD' | 'DELETE'](req, { params: Promise.resolve({ ...params, uploadId }) });
    }
    const create = (key: string, at: { recordId: string; checkId: string }) => call(key, at, 'POST', null, { 'upload-length': String(PDF.length), 'upload-metadata': `filename ${b64('Снимка.pdf')}` });
    async function download(key: string, recordId: string, attachmentId: string): Promise<Response> {
        const tenantSlug = signIn(key);
        const route = await import('@/app/api/t/[tenantSlug]/pm/checklist-records/[recordId]/files/[attachmentId]/route');
        return route.GET(new NextRequest(`${APP}/api/t/${tenantSlug}/pm/checklist-records/${recordId}/files/${attachmentId}`), { params: Promise.resolve({ tenantSlug, recordId, attachmentId }) });
    }

    beforeAll(async () => {
        process.env.PM_FILES = '1';
        process.env.STORAGE_PROVIDER = 'local';
        process.env.CLAMAV_HOST = `127.0.0.1:${await clamd.start()}`;
        process.env.APP_URL = APP;
        process.env.RATE_LIMIT_ENABLED = '0';
        resetScannerHealthForTests();
        resetTusServerForTests();
        world = await makeChecklistWorld(prisma, 'evid');
        // The routes read the role from the database.
        await prisma.tenantModuleRole.createMany({
            data: [['max', 'MEMBER'], ['vic', 'VIEWER'], ['owner', 'OWNER']].map(([key, role]) => ({ tenantId: world.a, userId: world.users[key!]!, module: 'PM' as const, role: role as never })),
            skipDuplicates: true,
        });
        checklist = (await createChecklist(world.member(), world.projectId, checklistContent('Doors'))).checklist;
    });

    beforeEach(async () => {
        await prisma.notification.deleteMany({ where: { tenantId: world.a } });
        mockPublished.length = 0;
    });

    afterAll(async () => {
        await clamd.stop();
        for (const k of ENV) {
            if (saved[k] === undefined) delete process.env[k];
            else process.env[k] = saved[k];
        }
        const both = { in: [world.a, world.b] };
        await prisma.attachment.deleteMany({ where: { tenantId: both } });
        await prisma.fileUpload.deleteMany({ where: { tenantId: both } });
        await prisma.storedFile.deleteMany({ where: { tenantId: both } });
        await prisma.storedFileRemoval.deleteMany({ where: { tenantId: both } });
        await world.end();
        await prisma.$disconnect();
        fs.rmSync(ROOT, { recursive: true, force: true });
    });

    describe("an upload through the record's own routes", () => {
        it('goes up, is attached to the result, and is reached through no other place', async () => {
            const at = await passed();
            const other = await passed();
            const started = await create('max', at);
            expect(started.status).toBe(201);
            const id = started.headers.get('location')!.split('/').pop()!;
            expect(started.headers.get('location')).toBe(`/api/t/${world.a}/pm/checklist-records/${at.recordId}/results/${at.checkId}/uploads/${id}`);
            // Another record's routes and the items': the same 404.
            const tenantSlug = signIn('max');
            const items = await import('@/app/api/t/[tenantSlug]/pm/uploads/[uploadId]/route');
            const asItems = await items.DELETE(new NextRequest(`${APP}/x`, { method: 'DELETE' }), { params: Promise.resolve({ tenantSlug, uploadId: id }) });
            expect([(await call('max', other, 'DELETE', id)).status, asItems.status]).toEqual([404, 404]);

            const last = await call('max', at, 'PATCH', id, { 'upload-offset': '0', 'content-type': 'application/offset+octet-stream' }, PDF);
            expect(last.status).toBe(204);
            const attachmentId = last.headers.get(ATTACHMENT_ID_HEADER)!;
            expect(await prisma.attachment.findUniqueOrThrow({ where: { id: attachmentId } })).toMatchObject({ parent: 'CHECK_RESULT', checkResultId: at.resultId, workItemId: null, pageId: null, commentId: null });
            expect(await check(id)).toBe('CLEAN');

            // Read through its record alone, by whoever reads checklists there.
            expect((await download('vic', at.recordId, attachmentId)).status).toBe(302);
            expect((await download('vic', other.recordId, attachmentId)).status).toBe(404);
            expect(await reasonOf(readAttachmentFile(member(), attachmentId, 'download'))).toMatch(/^404/);
            expect(await reasonOf(readAttachmentFile(world.outsider(), attachmentId, 'download', filesOfChecklistRecord(at.recordId)))).toMatch(/^404/);
            const entry = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: world.a, action: 'FILE_DOWNLOADED', entityId: attachmentId } });
            expect(entry.metadataJson).toMatchObject({ checkResultId: at.resultId });
        });

        it('is refused to a viewer and to a key, before the check has a result, and past the cap', async () => {
            const at = await passed();
            expect((await create('vic', at)).status).toBe(403);
            expect(await reasonOf(begin(at, { ...member(), apiKeyId: 'key-1' }))).toBe('NOT_A_PERSON');
            const empty = await start();
            expect(await reasonOf(begin({ recordId: empty.id, checkId: checkOf(empty, 'Alarm set').id }))).toBe('RESULT_REQUIRED');
            expect(await listCheckResultEvidence(member(), empty.id, checkOf(empty, 'Alarm set').id)).toEqual({ checkResultId: null, attachments: [], viewer: { attach: false } });
            for (let n = 0; n < EVIDENCE_PER_CHECK_RESULT; n++) await begin(at);
            expect(await reasonOf(begin(at))).toBe('TOO_MANY_ATTACHMENTS');
        });

        it('answers 404 while the deployment keeps files closed', async () => {
            const at = await passed();
            process.env.PM_FILES = '0';
            const closed = await create('max', at);
            process.env.PM_FILES = '1';
            expect(closed.status).toBe(404);
        });
    });

    describe('what evidence decides', () => {
        it('completes a check that asks for it once the file is clean, and the sign-off keeps its hash', async () => {
            const at = await passed();
            expect((await alarm(at.recordId)).gaps).toEqual(['EVIDENCE_REQUIRED']);
            const { id } = await begin(at);
            const attachmentId = await arrive(id, at);
            expect(await alarm(at.recordId)).toMatchObject({ evidence: { available: 0, checking: 1, held: 0 }, gaps: ['EVIDENCE_REQUIRED', 'EVIDENCE_CHECKING'] });
            expect(await reasonOf(signChecklistRecordSection(signer(), at.recordId, at.sectionId))).toBe('SECTION_NOT_READY');

            mockPublished.length = 0;
            await check(id);
            expect(mockPublished).toContainEqual(expect.objectContaining({ kind: 'checklistRecord', id: at.recordId }));
            expect(await alarm(at.recordId)).toMatchObject({ evidence: { available: 1, checking: 0, held: 0 }, gaps: [] });
            const list = await listCheckResultEvidence(member(), at.recordId, at.checkId);
            expect(list).toMatchObject({ checkResultId: at.resultId, viewer: { attach: true }, attachments: [{ id: attachmentId, fileName: 'Снимка.pdf', state: 'available', removable: true }] });
            expect(await listCheckResultEvidence(world.viewer(), at.recordId, at.checkId)).toMatchObject({ viewer: { attach: false }, attachments: [{ removable: false }] });

            // The clean file made the section ready: its signer is told, and nobody else (A33d).
            expect((await prisma.notification.findMany({ where: { tenantId: world.a } })).map((n) => [n.userId, n.type])).toEqual([[signer().userId, 'PM_CHECKLIST_SIGN_OFF_REQUESTED']]);

            const signed = await signChecklistRecordSection(signer(), at.recordId, at.sectionId);
            const row = await prisma.checkResult.findUniqueOrThrow({ where: { id: at.resultId } });
            const section = await prisma.checklistSection.findUniqueOrThrow({ where: { id: at.sectionId } });
            const alarmKey = checkOf(signed, 'Alarm set').checkKey;
            const text = canonicalSectionResults(section.sectionKey, section.contentHash, [
                { checkKey: alarmKey, value: 'PASSED', recordedByUserId: row.recordedByUserId, recordedAt: row.recordedAt.toISOString(), remarkHash: null, workItemId: null, workItemOpenedHere: false, evidenceHashes: [PDF_HASH] },
            ]);
            expect(inside(signed).signOff!.resultsHash).toBe(createHash('sha256').update(text).digest('hex'));
        });

        it('changes no more once its section is signed, for the usecases and for any other writer', async () => {
            const at = await passed();
            const attachmentId = await attached(at);
            // One more is on its way when the section is signed.
            const late = await begin(at);
            await signChecklistRecordSection(signer(), at.recordId, at.sectionId);
            expect([await reasonOf(begin(at)), await reasonOf(removeCheckResultEvidence(member(), at.recordId, at.checkId, attachmentId))]).toEqual(['SECTION_SIGNED', 'SECTION_SIGNED']);
            expect(await listCheckResultEvidence(member(), at.recordId, at.checkId)).toMatchObject({ viewer: { attach: false }, attachments: [{ id: attachmentId, removable: false }] });

            const reserved = (await prisma.tenantFileUsage.findUniqueOrThrow({ where: { tenantId: world.a } })).reservedByteCount;
            expect(await arrive(late.id, at)).toBeNull();
            expect(await check(late.id)).toBe('PARENT_GONE');
            expect((await prisma.tenantFileUsage.findUniqueOrThrow({ where: { tenantId: world.a } })).reservedByteCount).toBe(reserved - BigInt(PDF.length));

            const file = await prisma.attachment.findUniqueOrThrow({ where: { id: attachmentId } });
            const insert = runInPmContext(member(), (db) =>
                db.attachment.create({ data: { tenantId: world.a, parent: 'CHECK_RESULT', checkResultId: at.resultId, storedFileId: file.storedFileId, createdByUserId: file.createdByUserId } }),
            );
            await expect(insert).rejects.toThrow(/SECTION_SIGNED/);
            await expect(runInPmContext(member(), (db) => db.attachment.updateMany({ where: { id: attachmentId }, data: { deletedAt: new Date(), deletionId: 'd' } }))).rejects.toThrow(/SECTION_SIGNED/);
        });

        it('stays with a completed record, is refused on a cancelled one and in an archived project, and is removed from an open one', async () => {
            const at = await passed();
            const attachmentId = await attached(at);
            const r = await getChecklistRecord(member(), at.recordId);
            await recordCheckResult(member(), r.id, checkOf(r, 'Gate locked').id, { value: 'PASSED' });
            await recordCheckResult(member(), r.id, checkOf(r, 'Lights on').id, { value: 'PASSED' });
            const signed = await signChecklistRecordSection(signer(), r.id, at.sectionId);
            await completeChecklistRecord(member(), r.id, signed.version);
            expect(await reasonOf(begin(at))).toBe('RECORD_COMPLETED');
            await expect(runInPmContext(member(), (db) => db.attachment.updateMany({ where: { id: attachmentId }, data: { deletedAt: new Date(), deletionId: 'd' } }))).rejects.toThrow(/RECORD_FROZEN/);
            expect((await download('vic', r.id, attachmentId)).status).toBe(302);

            const open = await passed();
            const gone = await attached(open);
            await setProjectArchived(world.owner(), world.projectId, true);
            const archived = await reasonOf(begin(open));
            await setProjectArchived(world.owner(), world.projectId, false);
            expect(archived).toBe('PROJECT_ARCHIVED');
            expect(await reasonOf(removeCheckResultEvidence(world.viewer(), open.recordId, open.checkId, gone))).toBe('PM_CHECKLISTS_RECORD_REQUIRED');
            await removeCheckResultEvidence(member(), open.recordId, open.checkId, gone);
            expect((await alarm(open.recordId)).gaps).toEqual(['EVIDENCE_REQUIRED']);
            expect(await world.audits(gone, 'ATTACHMENT_REMOVED')).toBe(1);

            await cancelChecklistRecord(member(), open.recordId, {}, (await getChecklistRecord(member(), open.recordId)).version);
            expect(await reasonOf(begin(open))).toBe('RECORD_CANCELLED');
        });
    });

    describe('a held file', () => {
        it('keeps the section from its sign-off, rings its uploader about the record, and is let out by an owner', async () => {
            const at = await passed();
            const attachmentId = await attached(at, FOUND);
            expect(await alarm(at.recordId)).toMatchObject({ evidence: { available: 0, checking: 0, held: 1 }, gaps: ['EVIDENCE_REQUIRED', 'EVIDENCE_HELD'] });
            expect(await reasonOf(signChecklistRecordSection(signer(), at.recordId, at.sectionId))).toBe('SECTION_NOT_READY');
            const scope = filesOfChecklistRecord(at.recordId);
            expect(await reasonOf(readAttachmentFile(member(), attachmentId, 'download', scope))).toBe('FILE_HELD');

            const [bell] = await prisma.notification.findMany({ where: { tenantId: world.a } });
            expect(bell).toMatchObject({ userId: member().userId, type: 'PM_FILE_QUARANTINED', message: 'A file you attached to a checklist record was quarantined by the malware check. It cannot be downloaded.' });
            expect(bell!.linkUrl).toContain(`/pm/checklists/records/${at.recordId}`);
            expect(bellSubject(bell!)).toEqual({ about: 'checklistRecord', id: at.recordId });
            expect((await listPmInbox(member(), { view: 'unread' } as never)).items.map((i) => i.id)).toEqual([bell!.id]);

            // The re-check's job finds the record by the attachment, as the person who asked.
            expect(await recheckHeldFile(member(), attachmentId, { scanner: { scan: async () => FOUND } })).toBe('UNCHANGED');
            expect(await recheckHeldFile(world.outsider(), attachmentId, { scanner: { scan: async () => CLEAN } })).toBe('NOT_HELD');
            await allowHeldFile(world.owner(), attachmentId, { reason: 'Our own scan of the door.' }, scope);
            expect((await alarm(at.recordId)).gaps).toEqual([]);
        });
    });

    it('names one place alone, and is not another workspace\'s to read or change', async () => {
        const at = await passed();
        const attachmentId = await attached(at);
        await expect(prisma.attachment.update({ where: { id: attachmentId }, data: { parent: 'WORK_ITEM' } })).rejects.toThrow(/Attachment_parent_columns/);
        const upload = await begin(at);
        await expect(prisma.fileUpload.update({ where: { id: upload.id }, data: { checkResultId: null } })).rejects.toThrow(/FileUpload_parent_columns/);
        expect(await reasonOf(listCheckResultEvidence(world.outsider(), at.recordId, at.checkId))).toMatch(/^404/);
        expect(await runInPmContext(world.outsider(), (db) => db.attachment.count({ where: { checkResultId: at.resultId } }))).toBe(0);
    });
});
