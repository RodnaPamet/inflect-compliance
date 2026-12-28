/**
 * Sending a filed status report and starting its draft by itself (Islestone module
 * 7.4c), on a real database as `app_user`, the job queue and the mailer captured:
 *
 *   - filing a report whose definition names a recipient list sends it once, also with
 *     two workers at once, to the list's people as they are then: active members who
 *     may read the project's reports, by their own choices, with a link and no word or
 *     figure of it; a correction is sent too and says which filing it replaces;
 *   - nothing filed while the switch is closed, or before a list was named, is sent
 *     later; what was lost is found by the quarter hour, for a week;
 *   - an email is asked again as it leaves: the switch, the report, its reader;
 *   - when a period has ended where the project works, one draft starts, with the rights
 *     of the person named to write it, and they are told; none for a writer who left or
 *     may not write any more, none beside a draft that waits, none for a pause's older
 *     periods; the job files and sends nothing;
 *   - the database holds the rest: another workspace sees nothing, a request deletes no
 *     sending, a sending is whole or not at all, a purge takes it with its project.
 */
import type { PrismaClient, Role } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';

let mockCtx: RequestContext;
jest.mock('@/app-layer/context', () => ({ ...jest.requireActual('@/app-layer/context'), getTenantCtx: async () => mockCtx }));
const mockQueued: Array<{ name: string; payload: Record<string, unknown> }> = [];
jest.mock('@/app-layer/jobs/queue', () => ({
    ...jest.requireActual('@/app-layer/jobs/queue'),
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
    attachments?: unknown[];
}
const mockSent: Sent[] = [];
jest.mock('@/lib/mailer', () => ({
    ...jest.requireActual<object>('@/lib/mailer'),
    sendEmail: async (message: Sent) => {
        mockSent.push(message);
    },
}));
// Whose rights the figures of a draft are read with.
const mockReadAs: Array<{ userId: string; role: string; actorType?: string }> = [];
jest.mock('@/app-layer/usecases/pm/project-status', () => {
    const actual = jest.requireActual('@/app-layer/usecases/pm/project-status');
    return {
        ...actual,
        getProjectStatusFacts: (ctx: { userId: string; role: string; actorType?: string }, ...rest: unknown[]) => {
            mockReadAs.push({ userId: ctx.userId, role: ctx.role, actorType: ctx.actorType });
            return actual.getProjectStatusFacts(ctx, ...rest);
        },
    };
});
jest.mock('next/navigation', () => ({
    ...jest.requireActual('next/navigation'),
    notFound: () => {
        throw new Error('NEXT_NOT_FOUND');
    },
    redirect: (to: string) => {
        throw new Error(`NEXT_REDIRECT ${to}`);
    },
}));

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { processOutbox } from '@/app-layer/notifications/processOutbox';
import { listPmInbox } from '@/app-layer/usecases/pm/inbox';
import { mailWorkspaceDigests } from '@/app-layer/usecases/pm/notification-digest';
import { getMyPmNotificationPreferences, updateMyPmNotificationPreferences } from '@/app-layer/usecases/pm/notification-preferences';
import { createProject, deleteProject, setProjectArchived, updateProject } from '@/app-layer/usecases/pm/project';
import { createRecipientList, setRecipientListArchived, setRecipientListMembers } from '@/app-layer/usecases/pm/recipient-list';
import { correctStatusReport, discardStatusReportDraft, draftStatusReport, fileStatusReport, getStatusReport, listStatusReports, saveStatusReportTexts } from '@/app-layer/usecases/pm/status-report';
import { createStatusReportDefinition, listStatusReportDefinitions, setStatusReportDefinitionArchived, updateStatusReportDefinition } from '@/app-layer/usecases/pm/status-report-definition';
import { finishStatusReportEmail } from '@/app-layer/usecases/pm/status-report-email';
import { startDueStatusReportDrafts } from '@/app-layer/usecases/pm/status-report-schedule';
import { SEND_LOOK_BACK_MS, sendFiledStatusReport, sendOwedStatusReports } from '@/app-layer/usecases/pm/status-report-send';
import { setTeamWorkingCalendar } from '@/app-layer/usecases/pm/working-calendar';
import { WORK_ITEM_PURGE_DAYS, purgeWorkspaceWorkItems } from '@/app-layer/usecases/pm/work-item-purge';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { purgeSoftDeletedTenants } from '@/app-layer/usecases/tenant-purge';
import { verifyAuditChain } from '@/lib/audit';
import { runPmStatusReportDraft, runPmStatusReportSend } from '@/lib/modules/pm/jobs';
import { runInPmContext } from '@/lib/pm/db-context';
import { statusReportsPageContext } from '@/lib/pm/server/status-report-pages.server';
import type { StatusReportDefinitionData, StatusReportPeriod } from '@/lib/pm/status/report-types';
import { tenantSystemUserId } from '@/lib/tenant-system-user';

import { prismaTestClient } from '../helpers/db';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(300_000);

/** Monday 17 March 2031 at nine, and the two weeks before it. */
const NOW = new Date('2031-03-17T09:00:00.000Z');
const WEEK = { from: '2031-03-10', to: '2031-03-16' };
const EARLIER = { from: '2031-03-03', to: '2031-03-09' };
const FILED = 'PM_STATUS_REPORT_FILED' as const;
const DRAFTED = 'PM_STATUS_REPORT_DRAFTED' as const;
const MAILBOX = 'compliance@example.com';
const ENV = ['PM_STATUS_REPORT_SENDING', 'APP_URL'] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const refusal = (status: number, reason: string) => ({ status, details: expect.objectContaining({ reason }) });

describeFn('sending a filed status report, and its schedule', () => {
    const prisma: PrismaClient = prismaTestClient();
    const w = new PmAnalyticsWorld(prisma, 'pm-rps');
    const w2 = new PmAnalyticsWorld(prismaTestClient(), 'pm-rpt2');
    let owner: RequestContext;
    let member: RequestContext;
    let viewer: RequestContext;
    let p = '';
    let steering = '';
    let made = 0;

    const open = () => void (process.env.PM_STATUS_REPORT_SENDING = '1');
    const close = () => void (process.env.PM_STATUS_REPORT_SENDING = '0');
    const system = (tenantId = w.tenantId) => buildTenantSystemJobContext({ tenantId, job: 'pm-status-report-send' });
    const whoIs = (userId: string) => Object.entries(w.users).find(([, id]) => id === userId)?.[0];
    const whose = (email: string) => email.split('-')[0]!;
    const setRole = (key: string, role: Role) => prisma.tenantMembership.updateMany({ where: { tenantId: w.tenantId, userId: w.users[key]! }, data: { role, clientLevel: role === 'CLIENT' ? 'CONTRIBUTOR' : null } });
    const setStatus = (key: string, status: 'ACTIVE' | 'DEACTIVATED') => prisma.tenantMembership.updateMany({ where: { tenantId: w.tenantId, userId: w.users[key]! }, data: { status } });

    interface Setup {
        projectId?: string;
        recipientListId?: string | null;
        autoDraft?: boolean;
        ownerUserId?: string | null;
        frequency?: 'WEEKLY' | 'MONTHLY';
    }
    const input = (name: string, over: Setup = {}) => ({ name, frequency: over.frequency ?? ('WEEKLY' as const), sections: ['SUMMARY' as const, 'FIGURES' as const, 'BLOCKED' as const], ownerUserId: over.ownerUserId ?? null, recipientListId: over.recipientListId ?? null, autoDraft: over.autoDraft ?? false });
    const define = async (over: Setup = {}): Promise<StatusReportDefinitionData> => createStatusReportDefinition(member, over.projectId ?? p, input(`Report ${(made += 1)}`, over), NOW);
    const definition = async (id: string, projectId = p) => (await listStatusReportDefinitions(viewer, projectId, NOW)).definitions.find((d) => d.id === id)!;
    /** One report of a definition, drafted and filed by the member. */
    const file = async (d: StatusReportDefinitionData, period: StatusReportPeriod = WEEK, now = NOW) => fileStatusReport(member, (await draftStatusReport(member, d.projectId, { definitionId: d.id, ...period }, now)).id, 1, now);
    const queued = (reportId: string) => mockQueued.filter((q) => q.name === 'pm-status-report-send' && q.payload.reportId === reportId).map((q) => q.payload);
    const send = async (reportId: string, now = NOW, tenantId = w.tenantId) => (await sendFiledStatusReport(await system(tenantId), reportId, now)).outcome;
    const sweep = async (now = NOW) => sendOwedStatusReports(await system(), now);
    const bells = async (reportId: string, type: typeof FILED | typeof DRAFTED = FILED) => (await prisma.notification.findMany({ where: { tenantId: w.tenantId, type, linkUrl: { endsWith: reportId } } })).map((n) => whoIs(n.userId)).sort();
    const outbox = async (reportId: string, type: typeof FILED | typeof DRAFTED = FILED) => prisma.notificationOutbox.findMany({ where: { tenantId: w.tenantId, type, dedupeKey: { contains: reportId } }, orderBy: { toEmail: 'asc' } });
    const audits = (action: string, entityId: string) => prisma.auditLog.findMany({ where: { tenantId: w.tenantId, action, entityId } });
    const drain = async () => {
        mockSent.length = 0;
        const result = await processOutbox({ tenantId: w.tenantId });
        return { result, sent: [...mockSent].sort((a, b) => a.to.localeCompare(b.to)) };
    };

    beforeAll(async () => {
        process.env.APP_URL = 'http://localhost:3000';
        open();
        await w.open();
        await w2.open();
        process.env.MODULE_PREVIEW_PM_TENANTS = `${w.tenantId},${w2.tenantId}`;
        [owner, member, viewer] = [w.as('owner'), w.as('member'), w.as('viewer')];
        p = w.projectId;
        await prisma.tenantNotificationSettings.create({ data: { tenantId: w.tenantId, defaultFromEmail: 'no-reply@example.com', complianceMailbox: MAILBOX } });
        // vic and mia read; lee has left since; gus was made a guest of the module and cleo a client, who is kept to their own pages.
        for (const [key, name] of [['vic', 'Viktor Unmistakable'], ['mia', 'Mia'], ['lee', 'Lee'], ['gus', 'Gus'], ['cleo', 'Cleo'], ['boris', 'Boris']] as const) await w.addMember(key, 'EDITOR', name);
        steering = (await createRecipientList(owner, null, { name: 'Steering', userIds: ['vic', 'mia', 'lee', 'gus', 'cleo'].map((k) => w.users[k]!) })).id;
        await setStatus('lee', 'DEACTIVATED');
        await setRole('cleo', 'CLIENT');
        await prisma.tenantModuleRole.create({ data: { tenantId: w.tenantId, userId: w.users.gus!, module: 'PM', role: 'GUEST' } });
    });
    beforeEach(() => {
        open();
        [mockQueued.length, mockSent.length, mockReadAs.length] = [0, 0, 0];
    });
    afterAll(async () => {
        for (const k of ENV) {
            if (saved[k] === undefined) delete process.env[k];
            else process.env[k] = saved[k];
        }
        await prisma.tenantNotificationSettings.deleteMany({ where: { tenantId: w.tenantId } });
        await w2.close();
        await w.close();
    });

    describe('the definition', () => {
        it('names a live list of the workspace or of its own project, by name and never by its people', async () => {
            const own = await createRecipientList(owner, p, { name: 'Platform people', userIds: [w.users.vic!] });
            const other = await createRecipientList(owner, w.otherProjectId, { name: 'Mobile people', userIds: [] });
            const old = await createRecipientList(owner, null, { name: 'Old board', userIds: [w.users.vic!] });
            await setRecipientListArchived(owner, null, old.id, true);
            const theirs = await createRecipientList(w2.as('owner'), null, { name: 'Elsewhere', userIds: [] });
            for (const recipientListId of [other.id, old.id, theirs.id, 'nothing']) await expect(define({ recipientListId })).rejects.toMatchObject(refusal(400, 'RECIPIENT_LIST_NOT_USABLE'));
            const d = await define({ recipientListId: own.id });
            expect(d).toMatchObject({ recipientList: { id: own.id, name: 'Platform people', archived: false }, autoDraft: false, autoDraftHeld: null });
            const listed = JSON.stringify(await listStatusReportDefinitions(viewer, p, NOW));
            expect([listed.includes(w.users.vic!), listed.includes('Unmistakable')]).toEqual([false, false]);
            const [entry] = await audits('STATUS_REPORT_DEFINITION_CREATED', d.id);
            expect(entry!.metadataJson).toMatchObject({ recipientListId: own.id, autoDraft: false });

            // The list is archived later: the definition says so, and may still be changed, not named to it again.
            await setRecipientListArchived(owner, p, own.id, true);
            const renamed = await updateStatusReportDefinition(member, p, d.id, input('Still named', { recipientListId: own.id }), d.version, NOW);
            expect(renamed).toMatchObject({ name: 'Still named', recipientList: { archived: true } });
            // A form of the release before sends neither field: both stay.
            const { recipientListId: _list, autoDraft: _auto, ...older } = input('From an older form');
            expect(await updateStatusReportDefinition(member, p, d.id, older, renamed.version, NOW)).toMatchObject({ name: 'From an older form', recipientList: { id: own.id } });
            const off = await updateStatusReportDefinition(member, p, d.id, input('Sent to nobody'), renamed.version + 1, NOW);
            expect(off.recipientList).toBeNull();
            const changed = (await audits('STATUS_REPORT_DEFINITION_UPDATED', d.id)).map((a) => a.metadataJson as Record<string, unknown>).find((m) => 'previousRecipientListId' in m);
            expect(changed).toMatchObject({ previousRecipientListId: own.id, recipientListId: null });
        });

        it('starts drafts by itself only for a named person', async () => {
            await expect(define({ autoDraft: true })).rejects.toMatchObject(refusal(400, 'STATUS_REPORT_AUTO_DRAFT_WRITER'));
            const d = await define({ autoDraft: true, ownerUserId: w.users.boris! });
            expect(d).toMatchObject({ autoDraft: true, autoDraftHeld: null });
            await expect(updateStatusReportDefinition(member, p, d.id, input('Nobody', { autoDraft: true }), d.version, NOW)).rejects.toMatchObject(refusal(400, 'STATUS_REPORT_AUTO_DRAFT_WRITER'));
            await setStatusReportDefinitionArchived(member, p, d.id, true, NOW);
        });

        it('takes on neither while the deployment sends nothing, says so, and may let both go', async () => {
            const d = await define({ recipientListId: steering, autoDraft: true, ownerUserId: w.users.boris! });
            close();
            expect((await listStatusReportDefinitions(viewer, p, NOW)).sending).toBe(false);
            await expect(define({ recipientListId: steering })).rejects.toMatchObject(refusal(409, 'STATUS_REPORT_SENDING_OFF'));
            await expect(define({ autoDraft: true, ownerUserId: w.users.boris! })).rejects.toMatchObject(refusal(409, 'STATUS_REPORT_SENDING_OFF'));
            const kept = await updateStatusReportDefinition(member, p, d.id, input('Kept', { recipientListId: steering, autoDraft: true, ownerUserId: w.users.boris! }), d.version, NOW);
            expect(kept).toMatchObject({ recipientList: { id: steering }, autoDraft: true });
            expect(await updateStatusReportDefinition(member, p, d.id, input('Let go'), kept.version, NOW)).toMatchObject({ recipientList: null, autoDraft: false });
        });
    });

    describe('a filed report', () => {
        it('is sent once to the people who may read it, with a link and nothing it says, also by two workers at once', async () => {
            const d = await define({ recipientListId: steering });
            const draft = await draftStatusReport(member, p, { definitionId: d.id, ...WEEK }, NOW);
            // lee left, gus is a guest and cleo a client: they may not read it, and only counts say so.
            expect(draft).toMatchObject({ willSend: { list: { id: steering, name: 'Steering', archived: false }, people: 2, leftOut: 3, sending: true }, sent: null });
            expect((await getStatusReport(viewer, draft.id, NOW)).willSend).toBeNull();
            await saveStatusReportTexts(member, draft.id, { sections: [{ key: 'SUMMARY', text: 'The kraken sleeps.' }] }, 1, NOW);
            const filed = await fileStatusReport(member, draft.id, 2, NOW);
            expect(filed).toMatchObject({ state: 'FILED', willSend: null, sent: { listName: 'Steering', state: 'WAITING', at: null, people: null } });
            expect(queued(filed.id)).toEqual([{ tenantId: w.tenantId, reportId: filed.id }]);
            expect((await audits('STATUS_REPORT_FILED', filed.id))[0]!.metadataJson).toMatchObject({ recipientListId: steering });

            // Its own job twice and the quarter hour's run, all at once: whichever comes first sends it, and the run may be that one.
            const [one, other, run] = await Promise.all([send(filed.id), send(filed.id), sweep()]);
            expect([one, other, run.sent === 1 ? 'SENT' : 'SENT_ALREADY'].sort()).toEqual(['SENT', 'SENT_ALREADY', 'SENT_ALREADY']);
            expect(run.failed).toBe(0);
            expect(await bells(filed.id)).toEqual(['mia', 'vic']);
            const bell = await prisma.notification.findFirstOrThrow({ where: { tenantId: w.tenantId, type: FILED, linkUrl: { endsWith: filed.id } } });
            expect(bell).toMatchObject({ title: 'New status report', message: `"${d.name}" (Platform) for 2031-03-10 to 2031-03-16 was filed.`, linkUrl: `/t/${w.tenantId}/pm/projects/PLT/status/reports/${filed.id}`, sourceModule: 'PM' });
            const entries = await audits('STATUS_REPORT_SENT', filed.id);
            expect(entries.map((e) => [e.userId, e.metadataJson])).toEqual([[tenantSystemUserId(w.tenantId), expect.objectContaining({ recipientListId: steering, recipients: 2, leftOut: 3, emails: 2 })]]);
            expect(['kraken', 'Unmistakable', w.users.vic!].filter((word) => JSON.stringify(entries).includes(word))).toEqual([]);

            const { result, sent } = await drain();
            expect(result).toEqual({ sent: 2, failed: 0, skipped: 0 });
            // Each to one reader, no copy to the compliance mailbox, no file, and no word of the report.
            expect(sent.map((m) => [whose(m.to), m.bcc, m.attachments])).toEqual([['mia', undefined, undefined], ['vic', undefined, undefined]]);
            expect(sent[0]!.text).toContain(`http://localhost:3000/t/${w.tenantId}/pm/projects/PLT/status/reports/${filed.id}`);
            expect(sent.filter((m) => /kraken|Steering|Unmistakable/.test(`${m.subject}${m.text}`.replace('Hi Viktor Unmistakable', '')))).toEqual([]);
            // On its page: how many and when, for whoever reads it.
            const shown = await getStatusReport(viewer, filed.id, NOW);
            expect(shown.sent).toEqual({ listName: 'Steering', state: 'SENT', at: NOW.toISOString(), people: 2 });
            expect(JSON.stringify(shown)).not.toMatch(/Unmistakable|vic-|mia-/);
            expect((await runPmStatusReportSend({ tenantId: w.tenantId, reportId: filed.id })).status).toBe('SENT_ALREADY');
            expect(await prisma.notification.count({ where: { tenantId: w.tenantId, type: FILED, linkUrl: { endsWith: filed.id } } })).toBe(2);
        });

        it("goes to the list as it is when it is sent, and is in each one's Inbox while they may read it", async () => {
            const list = await createRecipientList(owner, null, { name: 'Changing', userIds: [w.users.mia!] });
            const filed = await file(await define({ recipientListId: list.id }));
            await setRecipientListMembers(owner, null, list.id, [w.users.vic!, w.users.boris!]);
            expect(await send(filed.id)).toBe('SENT');
            expect(await bells(filed.id)).toEqual(['boris', 'vic']);
            const inbox = async () => (await listPmInbox(w.as('boris', 'MEMBER'), {} as never)).items.map((r) => r.type as string);
            expect(await inbox()).toContain(FILED);
            await prisma.project.update({ where: { id: p }, data: { deletedAt: new Date() } });
            expect(await inbox()).not.toContain(FILED);
            await prisma.project.update({ where: { id: p }, data: { deletedAt: null } });
        });

        it('that corrects another is sent as well, and says which filing it replaces', async () => {
            const d = await define({ recipientListId: steering });
            const first = await file(d);
            await send(first.id);
            const later = new Date('2031-03-19T09:00:00.000Z');
            const draft = await correctStatusReport(member, first.id, later);
            expect(draft.willSend).toMatchObject({ people: 2 });
            const second = await fileStatusReport(member, draft.id, draft.version, later);
            expect(await send(second.id, later)).toBe('SENT');
            expect(await bells(second.id)).toEqual(['mia', 'vic']);
            const bell = await prisma.notification.findFirstOrThrow({ where: { tenantId: w.tenantId, type: FILED, linkUrl: { endsWith: second.id } } });
            expect([bell.title, bell.message]).toEqual(['Status report corrected', `"${d.name}" (Platform) for 2031-03-10 to 2031-03-16 was corrected. It replaces the one filed on 2031-03-17.`]);
            expect((await outbox(second.id)).map((m) => m.subject)).toEqual(Array(2).fill(`Status report corrected: ${d.name} (Platform)`));
            // The one it replaces keeps what it says of its own sending.
            expect((await getStatusReport(viewer, first.id, later)).sent).toMatchObject({ state: 'SENT', people: 2 });
        });

        it('is not sent later when it was filed while the switch was closed, or before a list was named', async () => {
            const [d, bare] = [await define({ recipientListId: steering }), await define()];
            close();
            const draft = await draftStatusReport(member, p, { definitionId: d.id, ...WEEK }, NOW);
            expect(draft.willSend).toMatchObject({ people: 0, sending: false });
            const off = await fileStatusReport(member, draft.id, 1, NOW);
            open();
            const early = await file(bare);
            expect(early.sent).toBeNull();
            await updateStatusReportDefinition(member, p, bare.id, input(bare.name, { recipientListId: steering }), bare.version, NOW);
            await sweep();
            for (const { id } of [off, early]) {
                expect(await send(id)).toBe('NOT_OWED');
                expect([queued(id), await bells(id), await outbox(id), (await getStatusReport(viewer, id, NOW)).sent]).toEqual([[], [], [], null]);
            }
        });

        it('is found by the quarter hour when its job was lost, for a week, and says when it was not sent', async () => {
            const d = await define({ recipientListId: steering });
            const lost = await file(d);
            close();
            expect([await send(lost.id), await sweep(), (await runPmStatusReportSend({ tenantId: w.tenantId })).status]).toEqual(['CLOSED', { due: 0, sent: 0, failed: 0 }, 'SWEPT']);
            expect((await getStatusReport(viewer, lost.id, NOW)).sent!.state).toBe('NOT_SENT');
            open();
            const week = NOW.getTime() + SEND_LOOK_BACK_MS;
            expect((await getStatusReport(viewer, lost.id, new Date(week + 1000))).sent!.state).toBe('NOT_SENT');
            await sweep(new Date(week + 1000));
            expect(await bells(lost.id)).toEqual([]);
            expect(await sweep(new Date(week - 1000))).toMatchObject({ failed: 0 });
            expect(await bells(lost.id)).toEqual(['mia', 'vic']);
        });

        it("asks each person's own choice, and offers it only where reports are sent", async () => {
            const [mia, vic] = [w.as('mia', 'MEMBER'), w.as('vic', 'MEMBER')];
            await updateMyPmNotificationPreferences(mia, [{ type: FILED, inApp: false, email: 'OFF' }]);
            await updateMyPmNotificationPreferences(vic, [{ type: FILED, inApp: true, email: 'DAILY' }]);
            const d = await define({ recipientListId: steering });
            const draft = await draftStatusReport(member, p, { definitionId: d.id, ...WEEK }, NOW);
            expect(draft.willSend).toMatchObject({ people: 1, leftOut: 4 });
            await fileStatusReport(member, draft.id, 1, NOW);
            await send(draft.id);
            expect([await bells(draft.id), await outbox(draft.id)]).toEqual([['vic'], []]);
            expect((await getStatusReport(viewer, draft.id, NOW)).sent).toMatchObject({ people: 1 });
            // vic's daily digest carries it.
            await mailWorkspaceDigests(await system(), new Date(Date.now() + 60_000));
            const digests = await prisma.notificationOutbox.findMany({ where: { tenantId: w.tenantId, type: 'PM_NOTIFICATION_DIGEST' } });
            expect(digests.map((m) => [whose(m.toEmail), m.bodyText.includes(`"${d.name}" (Platform)`)])).toEqual([['vic', true]]);
            await updateMyPmNotificationPreferences(mia, [{ type: FILED, reset: true }]);
            await updateMyPmNotificationPreferences(vic, [{ type: FILED, reset: true }]);

            const offered = async () => (await getMyPmNotificationPreferences(mia)).rows.map((r) => r.type).filter((t) => t.startsWith('PM_STATUS_REPORT'));
            expect(await offered()).toEqual([DRAFTED, FILED]);
            close();
            expect(await offered()).toEqual([]);
            await expect(updateMyPmNotificationPreferences(mia, [{ type: FILED, inApp: true, email: 'OFF' }])).rejects.toMatchObject(refusal(400, 'TYPE_NOT_SENT'));
        });

        it('to an archived list is sent to nobody, and says so', async () => {
            const list = await createRecipientList(owner, null, { name: 'Disbanded', userIds: [w.users.vic!] });
            const d = await define({ recipientListId: list.id });
            await setRecipientListArchived(owner, null, list.id, true);
            const draft = await draftStatusReport(member, p, { definitionId: d.id, ...WEEK }, NOW);
            expect(draft.willSend).toMatchObject({ list: { archived: true }, people: 0, leftOut: 0 });
            await fileStatusReport(member, draft.id, 1, NOW);
            expect(await send(draft.id)).toBe('SENT');
            expect([await bells(draft.id), (await getStatusReport(viewer, draft.id, NOW)).sent]).toEqual([[], { listName: 'Disbanded', state: 'SENT', at: NOW.toISOString(), people: 0 }]);
        });
    });

    describe('its email, as it leaves', () => {
        beforeEach(() => prisma.notificationOutbox.deleteMany({ where: { tenantId: w.tenantId } }));

        it('goes to nobody who may no longer read it, whose address changed, or while the switch is closed', async () => {
            const filed = await file(await define({ recipientListId: steering }));
            await send(filed.id);
            const vic = await prisma.user.findUniqueOrThrow({ where: { id: w.users.vic! } });
            await setRole('mia', 'CLIENT');
            await prisma.user.update({ where: { id: vic.id }, data: { email: `new-${vic.email}` } });
            expect(await drain()).toEqual({ result: { sent: 0, failed: 0, skipped: 2 }, sent: [] });
            await setRole('mia', 'EDITOR');
            await prisma.user.update({ where: { id: vic.id }, data: { email: vic.email } });
            expect((await outbox(filed.id)).map((m) => [m.status, m.lastError])).toEqual(Array(2).fill(['FAILED', expect.stringMatching(/^REFUSED_BY_MODULE: its reader may no longer read/)]));

            const next = await file(await define({ recipientListId: steering }));
            await send(next.id);
            close();
            expect((await drain()).sent).toEqual([]);
            expect((await outbox(next.id)).map((m) => m.lastError)).toEqual(Array(2).fill('REFUSED_BY_MODULE: the deployment sends no status reports'));
        });

        it('leaves as it was written, for its reader alone; one about no report, a report that is gone or another workspace\'s is refused', async () => {
            const filed = await file(await define({ recipientListId: steering }));
            await send(filed.id);
            const [row] = await outbox(filed.id);
            const finish = (over: Partial<NonNullable<typeof row>> = {}) => finishStatusReportEmail({ ...row!, ...over } as never);
            expect(await finish()).toEqual({ refused: null, bodyText: row!.bodyText, bodyHtml: row!.bodyHtml, attachments: [], complianceCopy: false });
            expect(await finish({ dedupeKey: `${w.tenantId}:${FILED}:x` })).toEqual({ refused: 'it names no status report' });
            expect(await finish({ dedupeKey: row!.dedupeKey.replace(filed.id, 'gone') })).toEqual({ refused: 'the status report is gone' });
            expect(await finish({ tenantId: w2.tenantId })).toEqual({ refused: 'the status report is gone' });
        });
    });

    describe('the schedule', () => {
        const run = async (now = NOW) => startDueStatusReportDrafts(await buildTenantSystemJobContext({ tenantId: w.tenantId, job: 'pm-status-report-draft' }), now);
        const reportsOf = async (definitionId: string) => (await prisma.statusReport.findMany({ where: { tenantId: w.tenantId, definitionId }, orderBy: { periodTo: 'asc' } })).map((r) => ({ id: r.id, from: r.periodFrom.toISOString().slice(0, 10), to: r.periodTo.toISOString().slice(0, 10), filed: r.filedAt !== null, by: r.createdByUserId }));
        const day = (d: string, time = '09:00') => new Date(`2031-${d}T${time}:00.000Z`);
        /** Every definition of the tests before, out of the way. */
        const quiet = () => prisma.statusReportDefinition.updateMany({ where: { tenantId: w.tenantId }, data: { autoDraft: false } });
        beforeEach(async () => {
            await quiet();
        });

        it('starts one draft once a period has ended where the project works, also twice at once, and tells its writer', async () => {
            const d = await define({ autoDraft: true, ownerUserId: w.users.boris!, recipientListId: steering });
            const earlier = await file(d, EARLIER);
            mockReadAs.length = 0;
            // The week ends on Sunday; its draft is there on Monday, from six in the morning.
            expect(await run(day('03-16', '23:00'))).toMatchObject({ due: 0, started: 0 });
            expect(await run(day('03-17', '05:59'))).toMatchObject({ due: 0 });
            const both = await Promise.all([run(day('03-17', '06:00')), run(day('03-17', '06:00'))]);
            expect([both[0]!.started + both[1]!.started, both[0]!.failed + both[1]!.failed]).toEqual([1, 0]);
            const [first, draft, ...more] = await reportsOf(d.id);
            expect([first!.id, draft, more]).toEqual([earlier.id, { id: expect.any(String), ...WEEK, filed: false, by: tenantSystemUserId(w.tenantId) }, []]);

            // Its figures were read as the writer: with their role, as a job.
            expect(mockReadAs.every((r) => r.userId === w.users.boris && r.role === 'EDITOR' && r.actorType === 'JOB')).toBe(true);
            expect(mockReadAs.length).toBeGreaterThan(0);
            // The writer alone is told, once, and nothing was filed or sent.
            expect([await bells(draft!.id, DRAFTED), await bells(draft!.id)]).toEqual([['boris'], []]);
            expect(await prisma.statusReportSend.count({ where: { reportId: draft!.id } })).toBe(0);
            expect(queued(draft!.id)).toEqual([]);
            const mails = await outbox(draft!.id, DRAFTED);
            expect(mails.map((m) => [whose(m.toEmail), m.subject])).toEqual([['boris', `Status report to finish: ${d.name} (Platform)`]]);
            const [entry, ...others] = await audits('STATUS_REPORT_DRAFTED', draft!.id);
            expect([others, entry]).toEqual([[], expect.objectContaining({ userId: tenantSystemUserId(w.tenantId), metadataJson: expect.objectContaining({ bySchedule: true, writerUserId: w.users.boris!, ...WEEK }) })]);

            // The draft names nobody, on its page and in the list, and the writer files it as any other.
            const boris = w.as('boris', 'MEMBER');
            expect(await getStatusReport(boris, draft!.id, day('03-17'))).toMatchObject({ state: 'DRAFT', startedByItself: true, createdBy: null, version: 1, figuresOutOfDate: false });
            expect((await listStatusReports(viewer, p)).reports.find((r) => r.id === draft!.id)).toMatchObject({ startedByItself: true, by: null });
            expect(await fileStatusReport(boris, draft!.id, 1, day('03-17'))).toMatchObject({ state: 'FILED', filedBy: 'Boris', sent: { state: 'WAITING' } });
            expect((await listStatusReports(viewer, p)).reports.find((r) => r.id === draft!.id)).toMatchObject({ startedByItself: false, by: 'Boris' });
        });

        it("begins a project's day by its own calendar", async () => {
            // Edge works in Tokyo, nine hours ahead: Monday six in the morning there is Sunday 21:00 in UTC.
            await setTeamWorkingCalendar(owner, w.otherTeamId, { timeZone: 'Asia/Tokyo', workingWeekdays: [1, 2, 3, 4, 5] } as never);
            const [tokyo, utc] = [await define({ projectId: w.otherProjectId, autoDraft: true, ownerUserId: w.users.boris! }), await define({ autoDraft: true, ownerUserId: w.users.boris! })];
            for (const d of [tokyo, utc]) await file(d, EARLIER);
            const days = async () => [(await reportsOf(tokyo.id)).map((r) => r.to), (await reportsOf(utc.id)).map((r) => r.to)];
            await run(day('03-16', '20:59'));
            expect(await days()).toEqual([['2031-03-09'], ['2031-03-09']]);
            await run(day('03-16', '21:00'));
            expect(await days()).toEqual([['2031-03-09', '2031-03-16'], ['2031-03-09']]);
        });

        it('makes up for no pause: the last whole period alone, never beside a draft that waits, never one a person threw away', async () => {
            const d = await define({ autoDraft: true, ownerUserId: w.users.boris! });
            await file(d, { from: '2031-01-06', to: '2031-01-12' }, day('03-17', '01:00'));
            await run();
            const drafts = async () => (await reportsOf(d.id)).map((r) => [r.from, r.filed]);
            expect(await drafts()).toEqual([['2031-01-06', true], ['2031-03-10', false]]);
            // Two weeks later it still waits: nothing beside it, and the card says why.
            await run(day('03-31'));
            expect(await drafts()).toHaveLength(2);
            expect(await definition(d.id)).toMatchObject({ autoDraft: true, autoDraftHeld: 'DRAFT_WAITS' });
            // Thrown away, it does not come back; the last whole week does.
            const [, waiting] = await reportsOf(d.id);
            await discardStatusReportDraft(w.as('boris', 'MEMBER'), waiting!.id, 1);
            await run(day('03-17', '12:00'));
            expect(await drafts()).toEqual([['2031-01-06', true]]);
            await run(day('04-01'));
            expect(await drafts()).toEqual([['2031-01-06', true], ['2031-03-24', false]]);
            await run(day('04-01', '12:00'));
            expect(await drafts()).toHaveLength(2);
        });

        it('leaves a period a person has drafted already to them', async () => {
            const d = await define({ autoDraft: true, ownerUserId: w.users.boris! });
            const own = await draftStatusReport(member, p, { definitionId: d.id, ...WEEK }, NOW);
            await run();
            expect((await reportsOf(d.id)).map((r) => [r.id, r.by])).toEqual([[own.id, member.userId]]);
            await fileStatusReport(member, own.id, 1, NOW);
            await run();
            expect(await reportsOf(d.id)).toHaveLength(1);
        });

        it('starts nothing for a writer who left or may not write any more, says which, and goes on once somebody is named', async () => {
            const [gone, demoted] = [await w.addMember('gone', 'EDITOR', 'Petar Gone'), await w.addMember('ina', 'EDITOR', 'Ina')];
            const [left, lost] = [await define({ autoDraft: true, ownerUserId: gone }), await define({ autoDraft: true, ownerUserId: demoted })];
            const { id: membershipId } = await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: w.tenantId, userId: gone } });
            await removeTenantMember(owner, { membershipId });
            await setRole('ina', 'READER');
            expect(await run()).toMatchObject({ due: 1, started: 0, withoutWriter: 1, failed: 0 });
            expect([await reportsOf(left.id), await reportsOf(lost.id), mockReadAs]).toEqual([[], [], []]);
            expect(await definition(left.id)).toMatchObject({ owner: null, autoDraft: true, autoDraftHeld: 'NO_WRITER' });
            expect(await definition(lost.id)).toMatchObject({ autoDraftHeld: 'WRITER_CANNOT' });
            // Another field of the one whose writer left can still be changed.
            const { version } = await definition(left.id);
            await updateStatusReportDefinition(member, p, left.id, input('Renamed since', { autoDraft: true }), version, NOW);
            await updateStatusReportDefinition(member, p, left.id, input('Renamed since', { autoDraft: true, ownerUserId: w.users.boris! }), version + 1, NOW);
            expect(await run()).toMatchObject({ started: 1 });
            expect((await reportsOf(left.id)).map((r) => r.to)).toEqual(['2031-03-16']);
        });

        it('starts nothing of an archived definition, in an archived or deleted project, or while the switch is closed', async () => {
            const { id: q } = await createProject(owner, { teamId: w.teamId, name: 'Closing', keyPrefix: 'CLO' });
            const [archived, closing] = [await define({ autoDraft: true, ownerUserId: w.users.boris! }), await define({ projectId: q, autoDraft: true, ownerUserId: w.users.boris! })];
            await setStatusReportDefinitionArchived(member, p, archived.id, true, NOW);
            await setProjectArchived(owner, q, true);
            expect(await run()).toMatchObject({ due: 0, started: 0 });
            await setProjectArchived(owner, q, false);
            await deleteProject(owner, q);
            expect(await run()).toMatchObject({ due: 0, started: 0 });
            await prisma.project.update({ where: { id: q }, data: { deletedAt: null } });
            close();
            expect(await run()).toEqual({ due: 0, started: 0, withoutWriter: 0, failed: 0 });
            expect(await runPmStatusReportDraft({ tenantId: w.tenantId })).toMatchObject({ started: 0 });
            open();
            expect(await run()).toMatchObject({ due: 1, started: 1 });
            expect([await reportsOf(archived.id), (await reportsOf(closing.id)).length]).toEqual([[], 1]);
        });

        it("tells its writer while the draft still waits for them, and the person's own door stays a person's", async () => {
            const drafted = async (over: Setup = {}) => {
                const d = await define({ autoDraft: true, ownerUserId: w.users.boris!, ...over });
                await run();
                return { d, id: (await reportsOf(d.id))[0]!.id };
            };
            const [thrown, handed, waits] = [await drafted(), await drafted(), await drafted()];
            await prisma.notificationOutbox.deleteMany({ where: { tenantId: w.tenantId, status: 'PENDING', type: { not: DRAFTED } } });
            await discardStatusReportDraft(member, thrown.id, 1);
            await updateStatusReportDefinition(member, p, handed.d.id, input('Handed over', { autoDraft: true, ownerUserId: w.users.vic! }), handed.d.version, NOW);
            const { sent } = await drain();
            expect(sent.map((m) => m.text.includes(waits.id))).toContain(true);
            expect(sent.filter((m) => m.text.includes(thrown.id) || m.text.includes(handed.id))).toEqual([]);
            expect((await outbox(handed.id, DRAFTED)).map((m) => m.lastError)).toEqual(['REFUSED_BY_MODULE: the draft no longer waits for its reader']);

            const job = { ...w.as('boris', 'MEMBER'), actorType: 'JOB' as const };
            await expect(draftStatusReport(job, p, { definitionId: waits.d.id, ...EARLIER }, NOW)).rejects.toMatchObject({ details: { reason: 'NOT_A_PERSON' } });
            await expect(fileStatusReport(job, waits.id, 1, NOW)).rejects.toMatchObject({ details: { reason: 'NOT_A_PERSON' } });
        });
    });

    describe('beneath it all', () => {
        const asApp = <T>(fn: Parameters<typeof runInPmContext<T>>[1], ctx = member) => runInPmContext(ctx, fn);

        it('another workspace finds no sending, sends none, and names no list of this one', async () => {
            const filed = await file(await define({ recipientListId: steering }));
            expect(await send(filed.id, NOW, w2.tenantId)).toBe('NOT_OWED');
            const stranger = w2.as('owner');
            expect(await asApp((db) => db.statusReportSend.findMany({ where: { reportId: filed.id } }), stranger)).toEqual([]);
            const theirs = await prisma.statusReportSend.findFirstOrThrow({ where: { reportId: filed.id } });
            await expect(asApp((db) => db.statusReportSend.create({ data: { tenantId: w.tenantId, reportId: filed.id, recipientListId: steering } }), stranger)).rejects.toThrow(/row-level security/);
            expect((await asApp((db) => db.statusReportSend.updateMany({ where: { id: theirs.id }, data: { createdAt: NOW } }), stranger)).count).toBe(0);
            // A key of another workspace's list does not fit, whoever writes it.
            const elsewhere = await createRecipientList(stranger, null, { name: 'Theirs', userIds: [] });
            await expect(prisma.statusReportDefinition.updateMany({ where: { tenantId: w.tenantId }, data: { recipientListId: elsewhere.id } })).rejects.toThrow(/StatusReportDefinition_recipientListId_tenantId_fkey|[Ff]oreign key/);
            expect(await send(filed.id)).toBe('SENT');
        });

        it('a request deletes no sending, one is recorded whole and once, and a report owes one', async () => {
            const filed = await file(await define({ recipientListId: steering }));
            await expect(asApp((db) => db.statusReportSend.deleteMany({ where: { reportId: filed.id } }))).rejects.toThrow(/permission denied/);
            for (const data of [{ sentAt: NOW }, { sentAt: NOW, peopleCount: 1, emailCount: 2 }, { peopleCount: 1 }]) await expect(prisma.statusReportSend.updateMany({ where: { reportId: filed.id }, data })).rejects.toThrow(/StatusReportSend_sent_whole/);
            await expect(prisma.statusReportSend.create({ data: { tenantId: w.tenantId, reportId: filed.id, recipientListId: steering } })).rejects.toThrow(/Unique constraint/);
        });

        it("a list a definition names is in use: a project's purge takes the project's list, its reports and their sendings together", async () => {
            const { id: q } = await createProject(owner, { teamId: w.teamId, name: 'Short', keyPrefix: 'SHO' });
            const list = await createRecipientList(owner, q, { name: 'Short people', userIds: [w.users.vic!] });
            const filed = await file(await define({ projectId: q, recipientListId: list.id }));
            await send(filed.id);
            await expect(prisma.recipientList.delete({ where: { id: list.id } })).rejects.toThrow();
            await deleteProject(owner, q);
            const later = new Date(Date.now() + (WORK_ITEM_PURGE_DAYS + 1) * 86_400_000);
            await purgeWorkspaceWorkItems(await buildTenantSystemJobContext({ tenantId: w.tenantId, job: 'pm-work-item-purge' }), later);
            expect([await prisma.statusReport.count({ where: { projectId: q } }), await prisma.statusReportSend.count({ where: { reportId: filed.id } }), await prisma.recipientList.count({ where: { id: list.id } })]).toEqual([0, 0, 0]);
        });

        it("a link sent before the project's key changed leads to the report under the key it has, for whoever may read it", async () => {
            const { id: q } = await createProject(owner, { teamId: w.teamId, name: 'Renamed', keyPrefix: 'OLD' });
            const filed = await file(await define({ projectId: q, recipientListId: steering }));
            await updateProject(owner, q, { keyPrefix: 'NEW' });
            mockCtx = viewer;
            await expect(statusReportsPageContext(w.tenantId, 'OLD', filed.id)).rejects.toThrow(`NEXT_REDIRECT /t/${w.tenantId}/pm/projects/NEW/status/reports/${filed.id}`);
            expect(await statusReportsPageContext(w.tenantId, 'NEW', filed.id)).toMatchObject({ project: { key: 'NEW' } });
            await expect(statusReportsPageContext(w.tenantId, 'OLD')).rejects.toThrow('NEXT_NOT_FOUND');
            await expect(statusReportsPageContext(w.tenantId, 'PLT', filed.id)).rejects.toThrow('NEXT_NOT_FOUND');
            mockCtx = w.as('guest');
            await expect(statusReportsPageContext(w.tenantId, 'OLD', filed.id)).rejects.toThrow('NEXT_NOT_FOUND');
        });

        it('the audit chain verifies over all of it', async () => {
            expect((await verifyAuditChain(w.tenantId)).valid).toBe(true);
        });

        // Last: it empties the workspace.
        it('the purge of a deleted workspace takes them with it', async () => {
            const where = { where: { tenantId: w.tenantId } };
            expect(await prisma.statusReportSend.count(where)).toBeGreaterThan(0);
            await prisma.tenant.update({ where: { id: w.tenantId }, data: { deletedAt: new Date() } });
            await purgeSoftDeletedTenants({ tenantId: w.tenantId });
            expect([await prisma.statusReportSend.count(where), await prisma.statusReportDefinition.count(where), await prisma.recipientList.count(where)]).toEqual([0, 0, 0]);
        });
    });
});
