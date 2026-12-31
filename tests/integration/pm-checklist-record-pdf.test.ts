/**
 * The filed PDF of a completed checklist record (Islestone module A32f), against a
 * real database as `app_user`, with Platform's local store in a temporary
 * directory and the job queue captured:
 *
 *   - a completion asks for it, the job files it once as an attachment of the
 *     record, with the evidence named and its pictures drawn, and the malware check
 *     takes it like any upload;
 *   - it is read through its record by whoever reads the record, taken away by
 *     nobody, counted past the workspace's own limits and rings no bell;
 *   - one whose check could not finish is drawn once more and never a third time;
 *   - the quarter hour's sweep asks for one that was lost, for a day;
 *   - an open record, the deployment's closed switch and another workspace get none;
 *     the CHECKs hold the same for any writer.
 *
 * Islestone's `tests/integration/checklist-record-pdf.test.ts` (sub-phase 4.5c; its
 * owner decision 474), same licensor.
 */
import type { PrismaClient } from '@prisma/client';
import fs from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-record-pdf-'));
// Platform's local store reads its root once, when it is loaded.
process.env.FILE_STORAGE_ROOT = path.join(ROOT, 'store');
process.env.PM_FILE_UPLOAD_STAGING_PATH = path.join(ROOT, 'staging');

const mockQueued: Array<{ name: string; payload: Record<string, unknown> }> = [];
jest.mock('@/app-layer/jobs/queue', () => ({
    enqueue: async (name: string, payload: Record<string, unknown>) => {
        mockQueued.push({ name, payload });
        return { id: 'job' };
    },
}));

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { readAttachmentFile } from '@/app-layer/usecases/pm/attachment';
import { createChecklist } from '@/app-layer/usecases/pm/checklist';
import { evidenceUploadsOf, filesOfChecklistRecord, startEvidenceUpload } from '@/app-layer/usecases/pm/checklist-evidence';
import { completeChecklistRecord, getChecklistRecord, recordCheckResult, signChecklistRecordSection, startChecklistRecord } from '@/app-layer/usecases/pm/checklist-record';
import { fileChecklistRecordPdf } from '@/app-layer/usecases/pm/checklist-record-pdf-file';
import { PDF_UNFILED_AFTER_MS, PDF_WINDOW_MS } from '@/app-layer/usecases/pm/checklist-record-pdf-queue';
import { allowHeldFile } from '@/app-layer/usecases/pm/file-allow';
import { checkUpload } from '@/app-layer/usecases/pm/file-check';
import { sweepWorkspaceFiles } from '@/app-layer/usecases/pm/file-sweep';
import { makeFileThumbnail } from '@/app-layer/usecases/pm/file-thumbnail';
import { finishUpload } from '@/app-layer/usecases/pm/file-upload';
import { runPmChecklistRecordPdf } from '@/lib/modules/pm/jobs';
import type { ChecklistData } from '@/lib/pm/checklists/types';
import { runInPmContext } from '@/lib/pm/db-context';
import { stagedUploadPath } from '@/lib/pm/files/config';
import { resetScannerHealthForTests, type ScanVerdict } from '@/lib/pm/files/scanner';

import { prismaTestClient } from '../helpers/db';
import { checklistContent, makeChecklistWorld, type ChecklistWorld } from '../helpers/pm-checklist-world';
import { LocalClamd } from '../helpers/pm-files-clamd';
import { readPdf } from '../helpers/read-pdf';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const ENV = ['PM_FILES', 'CLAMAV_HOST', 'STORAGE_PROVIDER', 'APP_URL'] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const CLEAN: ScanVerdict = { kind: 'CLEAN', engine: 'test' };
const FOUND: ScanVerdict = { kind: 'FOUND', engine: 'test', signature: 'Test.Signature' };
const UNCHECKABLE: ScanVerdict = { kind: 'UNCHECKABLE', engine: 'test', signature: 'Heuristics.Limits.Exceeded' };
const JOB = 'pm-checklist-record-pdf';

describeFn("a completed checklist record's filed PDF", () => {
    const clamd = new LocalClamd();
    let world: ChecklistWorld;
    let checklist: ChecklistData;
    let picture: Buffer;
    const member = () => world.member();
    const system = (tenantId = world.a) => buildTenantSystemJobContext({ tenantId, job: JOB });
    const file = async (recordId: string, options: { rerender?: boolean } = {}) => fileChecklistRecordPdf(await system(), recordId, options);
    const check = async (uploadId: string, verdict: ScanVerdict = CLEAN) => (await checkUpload(await system(), uploadId, { scanner: { scan: async () => verdict } })).outcome;
    const pdfsOf = (recordId: string) => prisma.attachment.findMany({ where: { checklistRecordId: recordId }, orderBy: { createdAt: 'asc' }, include: { storedFile: true } });
    const asked = (recordId: string) => mockQueued.filter((q) => q.name === JOB && q.payload.recordId === recordId).map((q) => q.payload);

    /** A record with every check passed and one picture of evidence, clean and with its copy; completed unless asked not to be. */
    async function record({ complete = true } = {}): Promise<{ recordId: string }> {
        const section = checklist.current.sections.find((s) => s.signOffRequired)!;
        const r = await startChecklistRecord(member(), { checklistId: checklist.id, projectId: world.projectId, signers: { [section.sectionKey]: world.users.mia! } });
        const checks = r.sections.flatMap((s) => s.checks);
        // guardrail-allow: n+1 — the checks of one small checklist.
        for (const c of checks) await recordCheckResult(member(), r.id, c.id, { value: 'PASSED', remark: `Seen: ${c.title}` });
        const at = { recordId: r.id, checkId: checks.find((c) => c.title === 'Alarm set')!.id };
        const { id } = await startEvidenceUpload(member(), { ...at, fileName: 'Аларма.png', byteCount: BigInt(picture.length) });
        fs.mkdirSync(path.dirname(stagedUploadPath(id)), { recursive: true });
        fs.writeFileSync(stagedUploadPath(id), picture);
        const { attachmentId } = await finishUpload(member(), id, await evidenceUploadsOf(member(), at.recordId, at.checkId));
        await check(id);
        const { storedFileId } = await prisma.attachment.findUniqueOrThrow({ where: { id: attachmentId! } });
        await makeFileThumbnail(await system(), storedFileId);
        const signed = await signChecklistRecordSection(world.as('mia'), r.id, r.sections.find((s) => s.title === 'Inside')!.id);
        if (complete) await completeChecklistRecord(member(), r.id, signed.version);
        return { recordId: r.id };
    }

    beforeAll(async () => {
        process.env.PM_FILES = '1';
        process.env.STORAGE_PROVIDER = 'local';
        process.env.CLAMAV_HOST = `127.0.0.1:${await clamd.start()}`;
        resetScannerHealthForTests();
        process.env.APP_URL = 'http://localhost:3000';
        picture = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#aa5500' } }).png().toBuffer();
        world = await makeChecklistWorld(prisma, 'rpdf');
        checklist = (await createChecklist(member(), world.projectId, checklistContent('Doors'))).checklist;
    });

    beforeEach(async () => {
        await prisma.notification.deleteMany({ where: { tenantId: world.a } });
        mockQueued.length = 0;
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

    it('is asked for by the completion, filed once, checked like an upload, and read through its record', async () => {
        const { recordId } = await record();
        expect(asked(recordId)).toEqual([{ tenantId: world.a, recordId }]);
        expect((await getChecklistRecord(member(), recordId)).pdf).toEqual({ attachment: null, preparing: true });

        // The workspace's own total is used up: the module's file is counted all the same.
        const before = await prisma.tenantFileUsage.findUniqueOrThrow({ where: { tenantId: world.a } });
        await prisma.tenantFileSettings.create({ data: { tenantId: world.a, maxWorkspaceBytes: BigInt(1), maxFileBytes: BigInt(1) } });
        const filed = await runPmChecklistRecordPdf({ tenantId: world.a, recordId });
        await prisma.tenantFileSettings.delete({ where: { tenantId: world.a } });
        if (filed?.outcome !== 'FILED') throw new Error(`not filed: ${filed?.outcome}`);
        expect(mockQueued.filter((q) => q.name === 'pm-file-check').at(-1)?.payload).toEqual({ tenantId: world.a, uploadId: filed.uploadId });
        const [row] = await pdfsOf(recordId);
        expect(row).toMatchObject({ id: filed.attachmentId, parent: 'CHECKLIST_RECORD', placement: 'GENERATED', workItemId: null, pageId: null, commentId: null, checkResultId: null });
        expect((await getChecklistRecord(world.viewer(), recordId)).pdf).toMatchObject({ preparing: false, attachment: { id: filed.attachmentId, state: 'checking', generated: true, removable: false } });
        const usage = await prisma.tenantFileUsage.findUniqueOrThrow({ where: { tenantId: world.a } });
        expect(usage.reservedByteCount - before.reservedByteCount).toBe(BigInt(filed.bytes));

        expect(await check(filed.uploadId)).toBe('CLEAN');
        const read = (await getChecklistRecord(world.viewer(), recordId)).pdf!.attachment!;
        expect(read).toMatchObject({ state: 'available', preview: 'pdf' });
        expect(read.fileName).toMatch(/^Doors – \d{4}-\d{2}-\d{2}\.pdf$/);
        const { storedFile } = (await pdfsOf(recordId))[0]!;
        const bytes = fs.readFileSync(path.join(ROOT, 'store', storedFile.storageKey!));
        const text = (await readPdf(bytes)).text.replace(/\s+/g, '');
        const evidence = await prisma.storedFile.findFirstOrThrow({ where: { tenantId: world.a, uploadedByUserId: member().userId }, orderBy: { createdAt: 'desc' } });
        const wanted = ['Seen:Alarmset', 'Аларма.png', evidence.sha256!, (await getChecklistRecord(member(), recordId)).contentHash!];
        expect(wanted.filter((w) => !text.includes(w))).toEqual([]);
        expect(text).not.toMatch(/confidential|compliance/i); // often made for a client (#6818)
        expect(bytes.toString('latin1')).toMatch(/\/Subtype\s*\/Image/);

        // Through its own record alone; nobody takes it away; it is filed once.
        const scope = filesOfChecklistRecord(recordId);
        const other = await record({ complete: false });
        await expect(readAttachmentFile(world.viewer(), filed.attachmentId, 'download', scope)).resolves.toBeDefined();
        await expect(readAttachmentFile(member(), filed.attachmentId, 'download')).rejects.toMatchObject({ status: 404 });
        await expect(readAttachmentFile(member(), filed.attachmentId, 'download', filesOfChecklistRecord(other.recordId))).rejects.toMatchObject({ status: 404 });
        await expect(readAttachmentFile(world.outsider(), filed.attachmentId, 'download', scope)).rejects.toMatchObject({ status: 404 });
        expect(await file(recordId)).toEqual({ outcome: 'FILED_ALREADY' });
        expect(await world.audits(recordId, 'CHECKLIST_RECORD_PDF_FILED')).toBe(1);
        expect(await file(other.recordId)).toEqual({ outcome: 'NOT_COMPLETED' });
        expect((await getChecklistRecord(member(), other.recordId)).pdf).toBeUndefined();
    });

    it('is drawn once more when its check could not finish, never a third time, and rings nobody', async () => {
        const { recordId } = await record();
        const first = await file(recordId);
        if (first.outcome !== 'FILED') throw new Error(first.outcome);
        mockQueued.length = 0;
        // The signer heard that their section was ready (A33d); from here on nobody hears anything.
        expect(await prisma.notification.deleteMany({ where: { tenantId: world.a } })).toEqual({ count: 1 });
        expect(await check(first.uploadId, UNCHECKABLE)).toBe('UNCHECKED');
        expect(asked(recordId)).toEqual([{ tenantId: world.a, recordId, rerender: true }]);
        expect(await prisma.notification.count({ where: { tenantId: world.a } })).toBe(0);
        expect((await getChecklistRecord(member(), recordId)).pdf).toMatchObject({ attachment: { state: 'unchecked' } });

        const second = await file(recordId, { rerender: true });
        if (second.outcome !== 'FILED') throw new Error(second.outcome);
        expect((await pdfsOf(recordId)).map((p) => [p.id, p.deletedAt !== null])).toEqual([
            [first.attachmentId, true],
            [second.attachmentId, false],
        ]);
        expect(await check(second.uploadId, FOUND)).toBe('QUARANTINED');
        expect(await prisma.notification.count({ where: { tenantId: world.a } })).toBe(0);
        expect(await file(recordId, { rerender: true })).toEqual({ outcome: 'NOT_DUE' });
        // Held, it is let out like any file, by an owner, through its record.
        await allowHeldFile(world.owner(), second.attachmentId, { reason: 'We drew it ourselves.' }, filesOfChecklistRecord(recordId));
        expect((await getChecklistRecord(member(), recordId)).pdf).toMatchObject({ attachment: { state: 'available', allowed: true } });
    });

    it('is asked for again by the sweep, within a day of the completion', async () => {
        const { recordId } = await record();
        const completedAt = (await prisma.checklistRecord.findUniqueOrThrow({ where: { id: recordId } })).completedAt!.getTime();
        const swept = async (after: number) => {
            mockQueued.length = 0;
            await sweepWorkspaceFiles(await system(), new Date(completedAt + after));
            return asked(recordId).length;
        };
        expect([await swept(PDF_UNFILED_AFTER_MS - 1000), await swept(PDF_UNFILED_AFTER_MS + 1000), await swept(PDF_WINDOW_MS + 1000)]).toEqual([0, 1, 0]);
        await file(recordId);
        expect(await swept(PDF_UNFILED_AFTER_MS + 1000)).toBe(0);
    });

    it('is not made while the deployment keeps files closed, nor for another workspace', async () => {
        const done = await record();
        process.env.PM_FILES = '0';
        const closed = await runPmChecklistRecordPdf({ tenantId: world.a, recordId: done.recordId });
        const shown = (await getChecklistRecord(member(), done.recordId)).pdf;
        process.env.PM_FILES = '1';
        expect([closed, shown]).toEqual([null, undefined]);
        expect(await fileChecklistRecordPdf(await system(world.b), done.recordId)).toEqual({ outcome: 'NOT_FOUND' });
        expect(await pdfsOf(done.recordId)).toEqual([]);
    });

    it('is one live PDF a record, named by its record alone, for any writer', async () => {
        const { recordId } = await record();
        await file(recordId);
        const [pdf] = await pdfsOf(recordId);
        const again = runInPmContext(member(), (db) =>
            db.attachment.create({ data: { tenantId: world.a, parent: 'CHECKLIST_RECORD', placement: 'GENERATED', checklistRecordId: recordId, storedFileId: pdf!.storedFileId, createdByUserId: member().userId } }),
        );
        await expect(again).rejects.toThrow(/Unique constraint|Attachment_one_live_generated_per_record/);
        await expect(prisma.attachment.update({ where: { id: pdf!.id }, data: { placement: 'LISTED' } })).rejects.toThrow(/Attachment_placement_parent/);
        await expect(prisma.attachment.update({ where: { id: pdf!.id }, data: { checklistRecordId: null } })).rejects.toThrow(/Attachment_parent_columns/);
        expect(await runInPmContext(world.outsider(), (db) => db.attachment.count({ where: { checklistRecordId: recordId } }))).toBe(0);
    });
});
