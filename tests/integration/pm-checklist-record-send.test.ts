/**
 * Telling a completed checklist record's people, and the PDF their email carries
 * (Islestone module A33e), against a real database as `app_user`, with Platform's
 * local store in a temporary directory, the job queue and the mailer captured:
 *
 *   - they are told once, when the malware check of the filed PDF has ended for
 *     good, or at once where the deployment files none, and by the quarter hour's
 *     run for whatever was lost;
 *   - the record's recipient list, whoever started, completed and signed it, each
 *     once, while they read the record;
 *   - the email's PDF, and whether its reader may still have it, are decided as it
 *     leaves: only a clean one, within the bound, never to the compliance mailbox,
 *     and nothing at all to somebody who may no longer read the record.
 *
 * Islestone's `tests/integration/checklist-record-send.test.ts` and
 * `outbox-attachment.test.ts` (sub-phase 4.5c; its owner decisions 475 and 554), same
 * licensor.
 */
import type { PrismaClient } from '@prisma/client';
import fs from 'fs';
import os from 'os';
import path from 'path';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-record-send-'));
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
interface Sent {
    to: string;
    subject: string;
    text: string;
    html?: string;
    bcc?: string;
    attachments?: Array<{ filename: string; content: Buffer; contentType?: string }>;
}
const mockSent: Sent[] = [];
jest.mock('@/lib/mailer', () => ({
    ...jest.requireActual<object>('@/lib/mailer'),
    sendEmail: async (message: Sent) => {
        mockSent.push(message);
    },
}));

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { processOutbox } from '@/app-layer/notifications/processOutbox';
import { FileRepository } from '@/app-layer/repositories/pm/FileRepository';
import { createChecklist } from '@/app-layer/usecases/pm/checklist';
import { completeChecklistRecord, recordCheckResult, signChecklistRecordSection, startChecklistRecord } from '@/app-layer/usecases/pm/checklist-record';
import { RECORD_PDF_EMAIL_MAX_BYTES } from '@/app-layer/usecases/pm/checklist-record-email';
import { fileChecklistRecordPdf } from '@/app-layer/usecases/pm/checklist-record-pdf-file';
import { PDF_UNFILED_AFTER_MS, PDF_WINDOW_MS } from '@/app-layer/usecases/pm/checklist-record-pdf-queue';
import { SEND_LOOK_BACK_MS, sendDueChecklistRecords } from '@/app-layer/usecases/pm/checklist-record-send';
import { filesOfChecklistRecord } from '@/app-layer/usecases/pm/checklist-evidence';
import { allowHeldFile } from '@/app-layer/usecases/pm/file-allow';
import { checkUpload } from '@/app-layer/usecases/pm/file-check';
import { updateMyPmNotificationPreferences } from '@/app-layer/usecases/pm/notification-preferences';
import { createRecipientList } from '@/app-layer/usecases/pm/recipient-list';
import { runPmChecklistRecordSend } from '@/lib/modules/pm/jobs';
import type { ChecklistData } from '@/lib/pm/checklists/types';
import { resetScannerHealthForTests, type ScanVerdict } from '@/lib/pm/files/scanner';

import { prismaTestClient } from '../helpers/db';
import { makeChecklistWorld, type ChecklistWorld } from '../helpers/pm-checklist-world';
import { LocalClamd } from '../helpers/pm-files-clamd';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const ENV = ['PM_FILES', 'CLAMAV_HOST', 'STORAGE_PROVIDER', 'APP_URL'] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const CLEAN: ScanVerdict = { kind: 'CLEAN', engine: 'test' };
const FOUND: ScanVerdict = { kind: 'FOUND', engine: 'test', signature: 'Test.Signature' };
const UNCHECKABLE: ScanVerdict = { kind: 'UNCHECKABLE', engine: 'test', signature: 'Heuristics.Limits.Exceeded' };
const TYPE = 'PM_CHECKLIST_RECORD_COMPLETED' as const;
const MAILBOX = 'compliance@example.com';
const NOTE = {
    attached: "The checklist record's PDF is attached.",
    tooLarge: 'The PDF was too large to attach. Open the checklist record to download it.',
    unavailable: 'The PDF is not available as an attachment. Open the checklist record to see it.',
} as const;

describeFn("telling a completed checklist record's people", () => {
    const clamd = new LocalClamd();
    let world: ChecklistWorld;
    let checklist: ChecklistData;
    const member = () => world.member();
    const system = (tenantId = world.a) => buildTenantSystemJobContext({ tenantId, job: 'pm-checklist-record-send' });
    const whoIs = (userId: string) => Object.entries(world.users).find(([, id]) => id === userId)?.[0];
    const whoseAddress = (email: string) => /^pm-send-([a-z]+)-/.exec(email)?.[1];
    const queued = (name: string, recordId: string) => mockQueued.filter((q) => q.name === name && q.payload.recordId === recordId).map((q) => q.payload);
    const asks = (recordId: string) => [queued('pm-checklist-record-pdf', recordId).length, queued('pm-checklist-record-send', recordId).length];
    const bells = async (recordId: string) => (await prisma.notification.findMany({ where: { tenantId: world.a, type: TYPE, linkUrl: { endsWith: recordId } } })).map((n) => whoIs(n.userId)).sort();
    const outbox = () => prisma.notificationOutbox.findMany({ where: { tenantId: world.a, type: TYPE }, orderBy: { toEmail: 'asc' } });
    const send = (recordId: string, tenantId = world.a) => runPmChecklistRecordSend({ tenantId, recordId });
    /** What leaves when the outbox is drained: this suite's workspace alone. */
    const drain = async () => {
        mockSent.length = 0;
        const result = await processOutbox({ tenantId: world.a });
        return { result, sent: [...mockSent].sort((x, y) => x.to.localeCompare(y.to)) };
    };

    /** A record max started, mia signed and the owner completed: two passed, one failed. The email that asked mia to sign is put aside. */
    async function completed(name: string | null = null): Promise<string> {
        const section = checklist.current.sections.find((s) => s.signOffRequired)!;
        const r = await startChecklistRecord(member(), { checklistId: checklist.id, projectId: world.projectId, name, signers: { [section.sectionKey]: world.users.mia! } });
        const [gate, lights, alarm] = r.sections.flatMap((s) => s.checks);
        await recordCheckResult(member(), r.id, gate!.id, { value: 'PASSED', remark: 'The hinge is loose' });
        await recordCheckResult(member(), r.id, lights!.id, { value: 'FAILED' });
        await recordCheckResult(member(), r.id, alarm!.id, { value: 'PASSED' });
        const signed = await signChecklistRecordSection(world.as('mia'), r.id, r.sections.find((s) => s.signOff)!.id);
        await completeChecklistRecord(world.owner(), r.id, signed.version);
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: world.a, type: 'PM_CHECKLIST_SIGN_OFF_REQUESTED' } });
        return r.id;
    }
    async function filed(recordId: string, verdict: ScanVerdict = CLEAN, rerender = false): Promise<string> {
        const made = await fileChecklistRecordPdf(await system(), recordId, { rerender });
        if (made.outcome !== 'FILED') throw new Error(made.outcome);
        await checkUpload(await system(), made.uploadId, { scanner: { scan: async () => verdict } });
        return made.attachmentId;
    }
    const storedPdf = async (attachmentId: string) => (await prisma.attachment.findUniqueOrThrow({ where: { id: attachmentId }, include: { storedFile: true } })).storedFile;

    beforeAll(async () => {
        process.env.PM_FILES = '1';
        process.env.STORAGE_PROVIDER = 'local';
        process.env.CLAMAV_HOST = `127.0.0.1:${await clamd.start()}`;
        process.env.APP_URL = 'http://localhost:3000';
        resetScannerHealthForTests();
        world = await makeChecklistWorld(prisma, 'send');
        await prisma.tenantNotificationSettings.create({ data: { tenantId: world.a, defaultFromEmail: 'no-reply@example.com', complianceMailbox: MAILBOX } });
        // vic reads the records, lee has left since, sam has lost the module since, and mia signs too.
        const [lee, sam] = [await world.addUser('lee', 'EDITOR'), await world.addUser('sam', 'EDITOR')];
        const list = await createRecipientList(world.owner(), null, { name: 'Site managers', userIds: [world.users.vic!, lee, sam, world.users.mia!] });
        await prisma.tenantMembership.updateMany({ where: { tenantId: world.a, userId: lee }, data: { status: 'DEACTIVATED' } });
        await prisma.tenantMembership.updateMany({ where: { tenantId: world.a, userId: sam }, data: { role: 'AI_ADMIN' } });
        checklist = (
            await createChecklist(member(), world.projectId, {
                name: 'Opening',
                recipientListId: list.id,
                sections: [
                    { title: 'Outside', checks: [{ title: 'Gate locked' }, { title: 'Lights on' }] },
                    { title: 'Inside', signOffRequired: true, checks: [{ title: 'Alarm set' }] },
                ],
            })
        ).checklist;
    });

    beforeEach(async () => {
        process.env.PM_FILES = '1';
        await prisma.notification.deleteMany({ where: { tenantId: world.a } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: world.a } });
        [mockQueued.length, mockSent.length] = [0, 0];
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
        await prisma.tenantNotificationSettings.deleteMany({ where: { tenantId: both } });
        await world.end();
        await prisma.$disconnect();
        fs.rmSync(ROOT, { recursive: true, force: true });
    });

    it('tells each once, when the PDF is clean, and each email carries it', async () => {
        const recordId = await completed('Monday');
        expect(asks(recordId)).toEqual([1, 0]);
        const pdf = await storedPdf(await filed(recordId));
        expect(queued('pm-checklist-record-send', recordId)).toEqual([{ tenantId: world.a, recordId }]);

        expect(await send(recordId)).toEqual({ status: 'SENT', due: 1, sent: 1, failed: 0 });
        expect(await bells(recordId)).toEqual(['max', 'mia', 'owner', 'vic']);
        const bell = await prisma.notification.findFirstOrThrow({ where: { tenantId: world.a, type: TYPE } });
        expect(bell).toMatchObject({ title: 'Checklist record completed', message: 'The checklist record "Monday" (Opening, Depot) was completed: 2 passed, 1 failed, 0 not applicable, work items opened: 0.' });
        expect(bell.linkUrl).toContain(`/pm/checklists/records/${recordId}`);
        const audit = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: world.a, entityId: recordId, action: 'CHECKLIST_RECORD_SENT' } });
        expect(audit.metadataJson).toMatchObject({ recipients: 4, emails: 4, pdfCheck: 'CLEAN' });
        expect(await send(recordId)).toEqual({ status: 'SENT_ALREADY', due: 1, sent: 0, failed: 0 });
        expect(await bells(recordId)).toHaveLength(4);

        // What waits in the outbox names no file and says that none is there.
        const waiting = await outbox();
        expect(waiting.map((m) => [whoseAddress(m.toEmail), m.bodyText.includes(NOTE.unavailable), m.sourceModules])).toEqual(['max', 'mia', 'owner', 'vic'].map((who) => [who, true, ['PM']]));
        const { result, sent } = await drain();
        expect(result).toEqual({ sent: 4, failed: 0, skipped: 0 });
        expect(sent.map((m) => [whoseAddress(m.to), m.bcc, m.text.includes(NOTE.attached), m.html!.includes('PDF is attached.'), m.text.includes(NOTE.unavailable)])).toEqual(['max', 'mia', 'owner', 'vic'].map((who) => [who, undefined, true, true, false]));
        const bytes = fs.readFileSync(path.join(ROOT, 'store', pdf.storageKey!));
        expect(sent.map((m) => m.attachments?.map((a) => [a.filename, a.contentType, a.content.equals(bytes)]))).toEqual(sent.map(() => [['Opening – Monday.pdf', 'application/pdf', true]]));
        expect(sent[0]!.subject).toBe('Checklist record completed: "Monday" (Opening, Depot)');
        // Never a check, a remark or a person: they are in the PDF.
        expect(sent.filter((m) => /hinge|Gate locked|Lights on/.test(`${m.text}${m.html}`))).toEqual([]);
        expect(JSON.stringify(await outbox())).not.toContain('Opening – Monday.pdf');
    });

    it('gives neither the PDF nor the link to somebody who may no longer read the record when the email leaves', async () => {
        const recordId = await completed();
        await filed(recordId);
        await send(recordId);
        const vic = { tenantId: world.a, userId: world.users.vic! };
        const max = { id: world.users.max! };
        const address = (await prisma.user.findUniqueOrThrow({ where: max })).email;
        await prisma.tenantMembership.updateMany({ where: vic, data: { status: 'DEACTIVATED' } });
        await prisma.user.update({ where: max, data: { email: `new-${address}` } });
        const { result, sent } = await drain();
        await prisma.tenantMembership.updateMany({ where: vic, data: { status: 'ACTIVE' } });
        await prisma.user.update({ where: max, data: { email: address } });
        expect(result).toEqual({ sent: 2, failed: 0, skipped: 2 });
        expect(sent.map((m) => whoseAddress(m.to))).toEqual(['mia', 'owner']);
        const refused = (await outbox()).filter((m) => m.status !== 'SENT');
        expect(refused.map((m) => [whoseAddress(m.toEmail), m.status, m.lastError?.startsWith('REFUSED_BY_MODULE')])).toEqual([
            ['max', 'FAILED', true],
            ['vic', 'FAILED', true],
        ]);
        // Settled: the next pass has nothing to try again.
        expect((await drain()).result).toEqual({ sent: 0, failed: 0, skipped: 0 });
    });

    it('carries no PDF that is held, even one an owner let out, none over the bound and none that is not the one checked, and says so', async () => {
        const said = async (recordId: string) => {
            await send(recordId);
            const { sent } = await drain();
            const notes = Object.entries(NOTE).filter(([, words]) => sent.every((m) => m.text.includes(words)));
            return [sent.length, notes.map(([note]) => note), sent.flatMap((m) => m.attachments ?? []).length];
        };
        const held = await completed();
        const attachmentId = await filed(held, FOUND);
        expect(asks(held)).toEqual([1, 1]);
        await allowHeldFile(world.owner(), attachmentId, { reason: 'We drew it ourselves.' }, filesOfChecklistRecord(held));
        expect(await said(held)).toEqual([4, ['unavailable'], 0]);

        const large = await completed();
        await filed(large);
        // A stored file's size never changes, so the read of it is doubled.
        const read = FileRepository.liveRecordPdf.bind(FileRepository);
        const doubled = jest.spyOn(FileRepository, 'liveRecordPdf').mockImplementation(async (...args) => ({ ...(await read(...args))!, byteCount: BigInt(RECORD_PDF_EMAIL_MAX_BYTES + 1) }));
        expect(await said(large)).toEqual([4, ['tooLarge'], 0]);
        doubled.mockRestore();

        const changed = await completed();
        const { storageKey } = await storedPdf(await filed(changed));
        fs.appendFileSync(path.join(ROOT, 'store', storageKey!), 'x');
        expect(await said(changed)).toEqual([4, ['unavailable'], 0]);

        const gone = await completed();
        fs.rmSync(path.join(ROOT, 'store', (await storedPdf(await filed(gone))).storageKey!));
        expect(await said(gone)).toEqual([4, ['unavailable'], 0]);

        const closed = await completed();
        await filed(closed);
        process.env.PM_FILES = '0';
        expect(await said(closed)).toEqual([4, ['unavailable'], 0]);
    });

    it('sends nothing while the store does not answer, and all of it once it does', async () => {
        const recordId = await completed();
        const { storageKey } = await storedPdf(await filed(recordId));
        await send(recordId);
        // A directory where the object should be: the read fails, and not for want of one.
        const at = path.join(ROOT, 'store', storageKey!);
        fs.renameSync(at, `${at}.aside`);
        fs.mkdirSync(at);
        expect(await drain()).toEqual({ result: { sent: 0, failed: 0, skipped: 4 }, sent: [] });
        expect((await outbox()).map((m) => [m.status, m.attempts])).toEqual([1, 2, 3, 4].map(() => ['PENDING', 1]));
        fs.rmdirSync(at);
        fs.renameSync(`${at}.aside`, at);
        const { result, sent } = await drain();
        expect([result.sent, sent.filter((m) => m.attachments?.length === 1).length]).toEqual([4, 4]);
    });

    it('waits for the second PDF when the first could not be checked, and no longer', async () => {
        const recordId = await completed();
        await filed(recordId, UNCHECKABLE);
        expect(asks(recordId)).toEqual([2, 0]);
        await filed(recordId, UNCHECKABLE, true);
        expect(asks(recordId)).toEqual([2, 1]);
    });

    it('is asked for at once where the deployment files no PDF, and by the quarter hour for whatever was lost', async () => {
        process.env.PM_FILES = '0';
        const unfiled = await completed();
        expect(asks(unfiled)).toEqual([0, 1]);
        /** How often a record's people were told, once the quarter hour has run this long after its completion. */
        const told = async (recordId: string, after: number) => {
            const { completedAt } = await prisma.checklistRecord.findUniqueOrThrow({ where: { id: recordId } });
            expect((await sendDueChecklistRecords(await system(), new Date(completedAt!.getTime() + after))).failed).toBe(0);
            return world.audits(recordId, 'CHECKLIST_RECORD_SENT');
        };
        // While PDFs are filed it waits for this one, for the window it is made in.
        process.env.PM_FILES = '1';
        expect([await told(unfiled, PDF_UNFILED_AFTER_MS + 1000), await told(unfiled, PDF_WINDOW_MS + SEND_LOOK_BACK_MS + 1000)]).toEqual([0, 0]);
        process.env.PM_FILES = '0';
        expect([await told(unfiled, PDF_UNFILED_AFTER_MS - 1000), await told(unfiled, PDF_UNFILED_AFTER_MS + 1000), await told(unfiled, PDF_UNFILED_AFTER_MS + 1000)]).toEqual([0, 1, 1]);
        expect(await bells(unfiled)).toEqual(['max', 'mia', 'owner', 'vic']);

        // A PDF that never came: once its window has passed.
        process.env.PM_FILES = '1';
        const late = await completed();
        expect([await told(late, PDF_WINDOW_MS - 1000), await told(late, PDF_WINDOW_MS + 1000)]).toEqual([0, 1]);
        // A settled one whose job was lost: at the next quarter hour.
        const lost = await completed();
        await filed(lost);
        expect(await told(lost, PDF_UNFILED_AFTER_MS + 1000)).toBe(1);
    });

    it("asks each person's own choice, which is never the daily digest", async () => {
        const mia = world.as('mia');
        await expect(updateMyPmNotificationPreferences(mia, [{ type: TYPE, inApp: true, email: 'DAILY' }])).rejects.toMatchObject({ status: 400, details: { reason: 'DAILY_NOT_OFFERED' } });
        await expect(prisma.pmNotificationPreference.create({ data: { tenantId: world.a, userId: world.users.mia!, type: TYPE, inApp: true, emailDelivery: 'DAILY' } })).rejects.toThrow(/PmNotificationPreference_no_daily_types/);
        await updateMyPmNotificationPreferences(mia, [{ type: TYPE, inApp: true, email: 'OFF' }]);
        const recordId = await completed();
        await filed(recordId);
        await send(recordId);
        await updateMyPmNotificationPreferences(mia, [{ type: TYPE, reset: true }]);
        expect(await bells(recordId)).toEqual(['max', 'mia', 'owner', 'vic']);
        expect((await outbox()).map((m) => whoseAddress(m.toEmail))).toEqual(['max', 'owner', 'vic']);
    });

    it('tells nobody of a record that is open, or of another workspace', async () => {
        const open = await startChecklistRecord(member(), { checklistId: checklist.id, projectId: world.projectId, signers: { [checklist.current.sections.find((s) => s.signOffRequired)!.sectionKey]: world.users.mia! } });
        expect((await send(open.id)).status).toBe('NOT_COMPLETED');
        const done = await completed();
        expect((await send(done, world.b)).status).toBe('NOT_FOUND');
        expect([...(await bells(open.id)), ...(await bells(done))]).toEqual([]);
        // Every other email of the module leaves as it was written, with the workspace's copy.
        await recordCheckResult(member(), open.id, open.sections.flatMap((s) => s.checks).find((c) => c.title === 'Alarm set')!.id, { value: 'PASSED' });
        const { sent } = await drain();
        expect(sent.map((m) => [m.subject, m.bcc, m.attachments])).toEqual([['Your sign-off is requested: Inside', MAILBOX, undefined]]);
    });
});
