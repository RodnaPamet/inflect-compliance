/**
 * A project's status reports (Islestone module 7.4b), on a real database, as
 * `app_user`:
 *
 *   - a definition is one project's, its name unique there, its writer an active
 *     member who may write reports; it is archived and never deleted;
 *   - a draft holds the figures of the project's Status page as they were read; there
 *     is one open draft per definition and period, also when two people start at once;
 *   - filed, a report is read-only: the usecases say so and the database refuses the
 *     same from a writer that skips them, as `app_user` and as the login role (a real
 *     key rotation passes); what the project does later moves nothing in it;
 *   - a correction is the next revision, filed it replaces the one before, and both
 *     are read, on the page and as a PDF;
 *   - nothing in a report names a person but the texts people write and who filed it;
 *     its texts and figures are encrypted at rest and never in the audit trail;
 *   - a guest is refused, a viewer reads, and no API key, agent or job does either;
 *     another workspace finds nothing, by the usecase, the route, the page or SQL;
 *   - an archived project's reports are read-only; a purged project and a purged
 *     workspace take filed ones with them.
 */
import { NextRequest } from 'next/server';
import type { PrismaClient } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';

let mockCtx: RequestContext;
jest.mock('@/app-layer/context', () => ({ ...jest.requireActual('@/app-layer/context'), getTenantCtx: async () => mockCtx }));
// The key rotation queues its sweep, which its test runs itself.
jest.mock('@/app-layer/jobs/queue', () => ({
    ...jest.requireActual('@/app-layer/jobs/queue'),
    enqueue: async () => ({ id: 'status-reports-job' }),
    getQueue: () => ({ getJob: async () => null }),
}));
jest.mock('next/navigation', () => ({
    ...jest.requireActual('next/navigation'),
    notFound: () => {
        throw new Error('NEXT_NOT_FOUND');
    },
}));

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { runTenantDekRotation } from '@/app-layer/jobs/tenant-dek-rotation';
import { reportFactsOf, reportHash } from '@/app-layer/domain/pm/status/report-content';
import { createProject, deleteProject, setProjectArchived, updateProject } from '@/app-layer/usecases/pm/project';
import { getProjectStatusFacts } from '@/app-layer/usecases/pm/project-status';
import {
    correctStatusReport,
    discardStatusReportDraft,
    draftStatusReport,
    fileStatusReport,
    getStatusReport,
    listStatusReports,
    refreshStatusReportFigures,
    saveStatusReportTexts,
} from '@/app-layer/usecases/pm/status-report';
import { createStatusReportDefinition, listStatusReportDefinitions, setStatusReportDefinitionArchived, updateStatusReportDefinition } from '@/app-layer/usecases/pm/status-report-definition';
import { exportStatusReportPdf } from '@/app-layer/usecases/pm/status-report-pdf';
import { setTeamWorkingCalendar } from '@/app-layer/usecases/pm/working-calendar';
import { setWorkItemState, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { addWorkItemRelation } from '@/app-layer/usecases/pm/work-item-relations';
import { WORK_ITEM_PURGE_DAYS, purgeWorkspaceWorkItems } from '@/app-layer/usecases/pm/work-item-purge';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { purgeSoftDeletedTenants } from '@/app-layer/usecases/tenant-purge';
import { verifyAuditChain } from '@/lib/audit';
import { runInPmContext } from '@/lib/pm/db-context';
import { statusReportsPageContext } from '@/lib/pm/server/status-report-pages.server';
import { STATUS_REPORT_DEFINITIONS_MAX, STATUS_REPORT_SECTIONS, STATUS_REPORT_TEXT_MAX, type StatusReportData, type StatusReportSectionKey } from '@/lib/pm/status/report-types';
import { ensureTenantDek, rotateTenantDek } from '@/lib/security/tenant-key-manager';

import { prismaTestClient } from '../helpers/db';
import { elapseDekHold } from '../helpers/dek-rotation';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { readPdf } from '../helpers/read-pdf';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(300_000);

/** Monday 17 March 2031 at nine, and the week before it. */
const NOW = new Date('2031-03-17T09:00:00.000Z');
const TOMORROW = new Date('2031-03-18T09:00:00.000Z');
const WEEK = { from: '2031-03-10', to: '2031-03-16' };
const at = (s: string) => new Date(`2031-${s}:00.000Z`);
const conflict = (reason: string, more: Record<string, unknown> = {}) => ({ status: 409, details: expect.objectContaining({ reason, ...more }) });
const textOf = (r: StatusReportData, key: StatusReportSectionKey) => r.sections.find((s) => s.key === key)!.text;

describeFn("a project's status reports", () => {
    const prisma: PrismaClient = prismaTestClient();
    const w = new PmAnalyticsWorld(prisma, 'pm-rpt');
    const w2 = new PmAnalyticsWorld(prismaTestClient(), 'pm-rpb');
    let owner: RequestContext;
    let member: RequestContext;
    let viewer: RequestContext;
    let stranger: RequestContext;
    let p = '';
    let weekly = '';
    let zlatka = '';
    let made = 0;

    /** A definition of its own, so that a test's periods are its own. */
    const define = async (name = `Report ${(made += 1)}`, projectId = p) => (await createStatusReportDefinition(member, projectId, { name, frequency: 'WEEKLY', sections: [...STATUS_REPORT_SECTIONS], ownerUserId: null }, NOW)).id;
    const draft = async (definitionId?: string, now = NOW) => draftStatusReport(member, p, { definitionId: definitionId ?? (await define()), ...WEEK }, now);
    const filed = async (definitionId?: string) => {
        const d = await draft(definitionId);
        return fileStatusReport(member, d.id, d.version, NOW);
    };
    /** The stored row, sealed as it is. */
    const raw = async (id: string) => (await prisma.$queryRaw<Array<Record<string, unknown>>>`SELECT * FROM "pm"."StatusReport" WHERE "id" = ${id}`)[0]!;
    const asApp = <T>(fn: Parameters<typeof runInPmContext<T>>[1], ctx = member) => runInPmContext(ctx, fn);
    const audits = (action: string, entityId?: string) => prisma.auditLog.findMany({ where: { tenantId: w.tenantId, action, ...(entityId ? { entityId } : {}) } });

    beforeAll(async () => {
        await w.open();
        await w2.open();
        process.env.MODULE_PREVIEW_PM_TENANTS = `${w.tenantId},${w2.tenantId}`;
        [owner, member, viewer, stranger] = [w.as('owner'), w.as('member'), w.as('viewer'), w2.as('owner')];
        p = w.projectId;
        zlatka = await w.addMember('zlatka', 'EDITOR', 'Zlatka Unmistakable');
        // Done, slipped, blocked by an item of another project, started long ago and added in the week.
        await w.item('Sign-in page', 'DONE');
        await w.history('Sign-in page', [{ at: at('02-03T09:00'), category: 'STARTED', due: null }, { at: at('03-11T09:00'), category: 'DONE', due: null }]);
        await w.item('Contract', 'UNSTARTED', w.otherProjectId);
        await w.item('Billing', 'STARTED');
        await prisma.workItem.update({ where: { id: w.ids.Billing! }, data: { dueDate: new Date('2031-03-20'), assigneeId: zlatka, waitingOnUserId: zlatka } });
        await w.history('Billing', [
            { at: at('02-03T09:00'), category: 'STARTED', due: '2031-03-14' },
            { at: at('03-12T09:00'), category: 'STARTED', due: '2031-03-20', datesOnly: true, waitingOn: zlatka },
        ]);
        await addWorkItemRelation(owner, w.ids.Contract!, { type: 'BLOCKS', toId: w.ids.Billing! });
        await w.item('Export', 'BACKLOG');
        await w.history('Export', [{ at: at('03-13T09:00'), category: 'BACKLOG', due: null }]);
        weekly = await define('Weekly');
    });
    afterAll(async () => {
        await w2.close();
        await w.close();
    });

    describe('a definition', () => {
        const input = (over: Record<string, unknown> = {}) => ({ name: 'Steering', frequency: 'MONTHLY' as const, sections: ['NEXT', 'SUMMARY', 'DONE'] as StatusReportSectionKey[], ownerUserId: zlatka, ...over });

        it('is set up by whoever may edit the project, with its sections in order and the dates it proposes, audited', async () => {
            const d = await createStatusReportDefinition(member, p, input({ name: '  <b>Steering</b>\n committee ' }), NOW);
            expect(d).toMatchObject({ name: 'Steering committee', frequency: 'MONTHLY', sections: ['SUMMARY', 'DONE', 'NEXT'], owner: { userId: zlatka, name: 'Zlatka Unmistakable' }, archived: false, version: 1, next: { from: '2031-02-01', to: '2031-02-28' } });
            const [entry] = await audits('STATUS_REPORT_DEFINITION_CREATED', d.id);
            expect(entry).toMatchObject({ userId: member.userId, entity: 'StatusReportDefinition' });
            const { definitions, today } = await listStatusReportDefinitions(viewer, p, NOW);
            expect(today).toBe('2031-03-17');
            expect(definitions.find((x) => x.id === d.id)).toEqual(d);
            await expect(createStatusReportDefinition(member, p, input({ name: 'Steering committee' }), NOW)).rejects.toMatchObject(conflict('STATUS_REPORT_NAME_TAKEN'));
            // The same name in another project is another report.
            await expect(createStatusReportDefinition(member, w.otherProjectId, input({ name: 'Steering committee' }), NOW)).resolves.toMatchObject({ projectId: w.otherProjectId });
        });

        it('changes only as the version the caller read, and not while it is archived', async () => {
            const d = await createStatusReportDefinition(member, p, input({ name: 'Changing' }), NOW);
            await expect(updateStatusReportDefinition(member, p, d.id, input({ name: 'Changed' }), undefined)).rejects.toMatchObject({ status: 428 });
            const next = await updateStatusReportDefinition(member, p, d.id, input({ name: 'Changed', ownerUserId: null }), d.version, NOW);
            expect(next).toMatchObject({ name: 'Changed', owner: null, version: 2 });
            await expect(updateStatusReportDefinition(member, p, d.id, input({ name: 'Too late' }), d.version, NOW)).rejects.toMatchObject(conflict('VERSION_CONFLICT', { currentVersion: 2 }));
            // Nothing changed: nothing written.
            expect(await updateStatusReportDefinition(member, p, d.id, input({ name: 'Changed', ownerUserId: null }), 2, NOW)).toEqual(next);
            expect(await audits('STATUS_REPORT_DEFINITION_UPDATED', d.id)).toHaveLength(1);

            expect(await setStatusReportDefinitionArchived(member, p, d.id, true, NOW)).toMatchObject({ archived: true, version: 3 });
            await expect(updateStatusReportDefinition(member, p, d.id, input(), 3, NOW)).rejects.toMatchObject(conflict('STATUS_REPORT_ARCHIVED'));
            await expect(draft(d.id)).rejects.toMatchObject(conflict('STATUS_REPORT_ARCHIVED'));
            expect(await setStatusReportDefinitionArchived(member, p, d.id, false, NOW)).toMatchObject({ archived: false });
            expect([(await audits('STATUS_REPORT_DEFINITION_ARCHIVED', d.id)).length, (await audits('STATUS_REPORT_DEFINITION_RESTORED', d.id)).length]).toEqual([1, 1]);
            // By another project's address it is not there.
            await expect(setStatusReportDefinitionArchived(member, w.otherProjectId, d.id, true, NOW)).rejects.toMatchObject({ status: 404 });
        });

        it('names as its writer only an active member who may write it, and nobody once they are removed', async () => {
            const refused = { status: 400, details: expect.objectContaining({ reason: 'STATUS_REPORT_WRITER' }) };
            for (const userId of [w.users.viewer!, w2.users.member!, 'nobody']) await expect(createStatusReportDefinition(member, p, input({ name: 'By whom', ownerUserId: userId }), NOW)).rejects.toMatchObject(refused);
            const leaver = await w.addMember('leaver', 'EDITOR', 'Petar Gone');
            const d = await createStatusReportDefinition(member, p, input({ name: 'By a leaver', ownerUserId: leaver }), NOW);
            const report = await draftStatusReport({ ...member, userId: leaver }, p, { definitionId: d.id, ...WEEK }, NOW);
            await fileStatusReport({ ...member, userId: leaver }, report.id, 1, NOW);

            const { id: membershipId } = await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: w.tenantId, userId: leaver } });
            await removeTenantMember(owner, { membershipId });
            expect((await listStatusReportDefinitions(member, p, NOW)).definitions.find((x) => x.id === d.id)).toMatchObject({ owner: null, version: 2 });
            const [entry] = await audits('STATUS_REPORT_WRITERS_CLEARED_ON_MEMBER_REMOVAL');
            expect(entry).toMatchObject({ entityId: membershipId });
            // What they filed stays filed, by a former member.
            expect(await getStatusReport(viewer, report.id, NOW)).toMatchObject({ state: 'FILED', filedBy: null });
        });

        it('a project holds so many, archived ones among them', async () => {
            const { id: full } = await createProject(owner, { teamId: w.teamId, name: 'Full', keyPrefix: 'FUL' });
            const row = { tenantId: w.tenantId, projectId: full, frequency: 'WEEKLY' as const, sections: ['SUMMARY'], createdByUserId: member.userId };
            await prisma.statusReportDefinition.createMany({ data: Array.from({ length: STATUS_REPORT_DEFINITIONS_MAX - 1 }, (_, i) => ({ ...row, name: `R${i}`, ...(i === 0 ? { archivedAt: NOW, archivedByUserId: member.userId } : {}) })) });
            // Two at once for the last place: one of them gets it.
            const both = await Promise.allSettled(['Last', 'One more'].map((name) => createStatusReportDefinition(member, full, input({ name, ownerUserId: null }), NOW)));
            expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
            expect(both.find((r) => r.status === 'rejected')).toMatchObject({ reason: conflict('STATUS_REPORT_LIMIT') });
            expect((await listStatusReportDefinitions(member, full, NOW)).definitions).toHaveLength(STATUS_REPORT_DEFINITIONS_MAX);
        });
    });

    describe('a draft', () => {
        it("holds the Status page's own figures and room for a text in each section", async () => {
            const d = await draft(weekly);
            expect(d).toMatchObject({ name: 'Weekly', projectKey: 'PLT', period: WEEK, revision: 1, state: 'DRAFT', version: 1, factsReadAt: NOW.toISOString(), figuresOutOfDate: false, filedAt: null, contentHash: null, corrects: null, correction: null, createdBy: 'member' });
            expect(d.sections).toEqual(STATUS_REPORT_SECTIONS.map((key) => ({ key, text: null })));
            const status = await getProjectStatusFacts(viewer, p, WEEK, NOW);
            expect(d.facts).toEqual(reportFactsOf(status, STATUS_REPORT_SECTIONS));
            // The histories have something in every list.
            expect(d.facts).toMatchObject({ done: { items: [{ title: 'Sign-in page' }] }, added: { items: [{ title: 'Export' }] }, slipped: { total: 1, items: [{ title: 'Billing', workingDays: 4 }] }, blocked: { items: [{ title: 'Billing', blockers: [{ title: 'Contract' }] }] }, figures: { openNow: 2, blocked: 1 } });
            const [entry] = await audits('STATUS_REPORT_DRAFTED', d.id);
            expect(entry).toBeDefined();
            // The dates after it are proposed next.
            expect((await listStatusReportDefinitions(member, p, NOW)).definitions.find((x) => x.id === weekly)!.next).toEqual({ from: '2031-03-17', to: '2031-03-23' });
        });

        it('there is one per definition and period, also when two people start at once', async () => {
            const definitionId = await define();
            const both = await Promise.allSettled([member, owner, member, owner].map((ctx) => draftStatusReport(ctx, p, { definitionId, ...WEEK }, NOW)));
            const [first] = both.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
            expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
            for (const r of both) if (r.status === 'rejected') expect(r.reason).toMatchObject(conflict('REPORT_DRAFT_OPEN', { reportId: first!.id }));
            // Another period, and another definition on the same one, are other reports.
            await expect(draftStatusReport(member, p, { definitionId, from: WEEK.from, to: '2031-03-15' }, NOW)).resolves.toMatchObject({ revision: 1 });
            await expect(draft()).resolves.toMatchObject({ period: WEEK });
            // And of a period with a filed report, that one is corrected.
            const done = await fileStatusReport(member, first!.id, 1, NOW);
            await expect(draft(definitionId)).rejects.toMatchObject(conflict('REPORT_PERIOD_FILED', { reportId: done.id }));
        });

        it('refuses a period the wrong way round, one that has not begun, and a definition of another project', async () => {
            const bad = (from: string, to: string) => draftStatusReport(member, p, { definitionId: weekly, from, to }, NOW);
            await expect(bad('2031-03-10', '2031-03-09')).rejects.toMatchObject({ status: 400, details: { reason: 'REPORT_PERIOD_ORDER' } });
            await expect(bad('2031-03-18', '2031-03-24')).rejects.toMatchObject({ status: 400, details: { reason: 'REPORT_PERIOD_AHEAD' } });
            await expect(draftStatusReport(member, w.otherProjectId, { definitionId: weekly, ...WEEK }, NOW)).rejects.toMatchObject({ status: 404 });
        });

        it('takes the texts people write, cleaned, section by section, and says when somebody else was first', async () => {
            const d = await draft();
            const one = await saveStatusReportTexts(member, d.id, { sections: [{ key: 'SUMMARY', text: '  All <script>alert(1)</script>well.\n\nIvan is back.  ' }] }, 1, NOW);
            expect([textOf(one, 'SUMMARY'), one.version]).toEqual(['All well.\n\nIvan is back.', 2]);
            const two = await saveStatusReportTexts(owner, d.id, { sections: [{ key: 'NEXT', text: 'Ship it.' }] }, 2, NOW);
            expect([textOf(two, 'SUMMARY'), textOf(two, 'NEXT'), two.facts]).toEqual(['All well.\n\nIvan is back.', 'Ship it.', d.facts]);
            await expect(saveStatusReportTexts(member, d.id, { sections: [{ key: 'NEXT', text: 'Mine.' }] }, 2, NOW)).rejects.toMatchObject(conflict('VERSION_CONFLICT', { currentVersion: 3 }));
            await expect(saveStatusReportTexts(member, d.id, { sections: [{ key: 'NEXT', text: 'Mine.' }] }, undefined, NOW)).rejects.toMatchObject({ status: 428 });
            await expect(saveStatusReportTexts(member, d.id, { sections: [{ key: 'NEXT', text: 'x'.repeat(STATUS_REPORT_TEXT_MAX + 1) }] }, 3, NOW)).rejects.toMatchObject({ status: 400, details: { reason: 'REPORT_TEXT_TOO_LONG' } });
            // The same again writes nothing.
            expect((await saveStatusReportTexts(member, d.id, { sections: [{ key: 'NEXT', text: 'Ship it.' }] }, 3, NOW)).version).toBe(3);
            expect(await audits('STATUS_REPORT_DRAFT_UPDATED', d.id)).toHaveLength(2);

            const short = (await createStatusReportDefinition(member, p, { name: 'Short', frequency: 'WEEKLY', sections: ['SUMMARY'], ownerUserId: null }, NOW)).id;
            const s = await draft(short);
            expect(Object.keys(s.facts).sort()).toEqual(['period', 'project']);
            await expect(saveStatusReportTexts(member, s.id, { sections: [{ key: 'RISKS', text: 'x' }] }, 1, NOW)).rejects.toMatchObject({ status: 400, details: { reason: 'REPORT_SECTION_UNKNOWN' } });
        });

        it('keeps its name and sections when the definition changes', async () => {
            const definitionId = await define('Before');
            const d = await draft(definitionId);
            await updateStatusReportDefinition(member, p, definitionId, { name: 'After', frequency: 'WEEKLY', sections: ['SUMMARY'], ownerUserId: null }, 1, NOW);
            expect(await getStatusReport(member, d.id, NOW)).toMatchObject({ name: 'Before', sections: d.sections });
        });

        it('can be thrown away, and the period is free again', async () => {
            const definitionId = await define();
            const d = await draft(definitionId);
            await expect(discardStatusReportDraft(member, d.id, undefined)).rejects.toMatchObject({ status: 428 });
            await expect(discardStatusReportDraft(member, d.id, 7)).rejects.toMatchObject(conflict('VERSION_CONFLICT'));
            await discardStatusReportDraft(member, d.id, 1);
            await expect(getStatusReport(member, d.id, NOW)).rejects.toMatchObject({ status: 404 });
            expect(await audits('STATUS_REPORT_DRAFT_DISCARDED', d.id)).toHaveLength(1);
            await expect(draft(definitionId)).resolves.toMatchObject({ revision: 1 });
        });

        it('is filed with figures read the same day: older ones are read again first', async () => {
            const d = await draft();
            expect((await getStatusReport(member, d.id, TOMORROW)).figuresOutOfDate).toBe(true);
            await expect(fileStatusReport(member, d.id, 1, TOMORROW)).rejects.toMatchObject(conflict('REPORT_FIGURES_OLD'));
            const fresh = await refreshStatusReportFigures(member, d.id, 1, TOMORROW);
            expect(fresh).toMatchObject({ version: 2, figuresOutOfDate: false, factsReadAt: TOMORROW.toISOString(), facts: { period: { asOf: '2031-03-18' } } });
            expect(await audits('STATUS_REPORT_FIGURES_UPDATED', d.id)).toHaveLength(1);
            await expect(fileStatusReport(member, d.id, 1, TOMORROW)).rejects.toMatchObject(conflict('VERSION_CONFLICT'));
            await expect(fileStatusReport(member, d.id, 2, TOMORROW)).resolves.toMatchObject({ state: 'FILED', filedAt: TOMORROW.toISOString() });
        });
    });

    describe('a filed report', () => {
        it('is never changed, whatever the project does after it', async () => {
            const { id: q } = await createProject(owner, { teamId: w.teamId, name: 'Rebuild', keyPrefix: 'REB' });
            for (const title of ['Walls', 'Roof']) {
                await w.item(title, 'STARTED', q);
                await w.history(title, [{ at: at('03-11T09:00'), category: 'STARTED', projectId: q }]);
            }
            await addWorkItemRelation(owner, w.ids.Walls!, { type: 'BLOCKS', toId: w.ids.Roof! });
            const definitionId = await define('Rebuild weekly', q);
            const d = await draftStatusReport(member, q, { definitionId, ...WEEK }, NOW);
            const written = await saveStatusReportTexts(member, d.id, { sections: [{ key: 'SUMMARY', text: 'Halfway.' }] }, 1, NOW);
            const before = await fileStatusReport(member, d.id, written.version, NOW);
            expect(before).toMatchObject({ state: 'FILED', filedBy: 'member', filedAt: NOW.toISOString(), facts: { project: { name: 'Rebuild' }, figures: { openNow: 2, blocked: 1, added: 2 } } });

            const walls = await prisma.workItem.findUniqueOrThrow({ where: { id: w.ids.Walls! }, select: { version: true } });
            await updateWorkItem(owner, w.ids.Walls!, { title: 'Brickwork' }, walls.version);
            const done = await prisma.workflowState.findFirstOrThrow({ where: { tenantId: w.tenantId, teamId: w.teamId, category: 'DONE' } });
            await setWorkItemState(owner, w.ids.Walls!, { stateId: done.id });
            await prisma.workItem.update({ where: { id: w.ids.Roof! }, data: { deletedAt: new Date() } });
            await updateProject(owner, q, { name: 'Renamed' });
            await setStatusReportDefinitionArchived(member, q, definitionId, true, NOW);

            // The project says something else now; the report does not.
            expect(await getProjectStatusFacts(member, q, WEEK, NOW)).not.toMatchObject({ openNow: 2 });
            expect(await getStatusReport(viewer, before.id, TOMORROW)).toEqual(before);
        });

        it('is refused to every usecase that changes a draft', async () => {
            const r = await filed();
            const refused = conflict('REPORT_FILED');
            await expect(saveStatusReportTexts(member, r.id, { sections: [{ key: 'SUMMARY', text: 'x' }] }, r.version, NOW)).rejects.toMatchObject(refused);
            await expect(refreshStatusReportFigures(member, r.id, r.version, NOW)).rejects.toMatchObject(refused);
            await expect(discardStatusReportDraft(member, r.id, r.version)).rejects.toMatchObject(refused);
            await expect(fileStatusReport(member, r.id, r.version, NOW)).rejects.toMatchObject(refused);
        });

        it('two people filing or changing one draft: what is filed is what the one who filed it read', async () => {
            const d = await draft();
            const both = await Promise.allSettled([fileStatusReport(member, d.id, 1, NOW), saveStatusReportTexts(owner, d.id, { sections: [{ key: 'SUMMARY', text: 'Not read by them' }] }, 1, NOW)]);
            expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
            const after = await getStatusReport(member, d.id, NOW);
            expect([after.state, textOf(after, 'SUMMARY')]).toEqual(both[0]!.status === 'fulfilled' ? ['FILED', null] : ['DRAFT', 'Not read by them']);
        });

        it('carries the hash of all it says', async () => {
            const r = await filed();
            // As the product reads it: the test's own client answers ciphertext.
            const row = await asApp((db) => db.statusReport.findFirstOrThrow({ where: { id: r.id } }));
            const hashed = { ...row, ...WEEK, factsReadAt: row.factsReadAt.toISOString(), filedByUserId: row.filedByUserId!, filedAt: row.filedAt!.toISOString() };
            expect(reportHash(hashed)).toBe(r.contentHash);
            expect(reportHash({ ...hashed, contentJson: row.contentJson.replace('null', '"x"') })).not.toBe(r.contentHash);
            const [entry] = await audits('STATUS_REPORT_FILED', r.id);
            expect(JSON.stringify(entry!.metadataJson)).toContain(r.contentHash);
        });

        it('names no person but in what people wrote, is encrypted, and leaves neither text nor titles in the audit trail', async () => {
            const d = await draft();
            await saveStatusReportTexts(member, d.id, { sections: [{ key: 'RISKS', text: 'The ferry may be late.' }] }, 1, NOW);
            const r = await fileStatusReport(member, d.id, 2, NOW);
            // Billing is Zlatka's, and waits on her.
            expect(JSON.stringify(r.facts)).toContain('Billing');
            for (const person of Object.values(w.users)) expect(JSON.stringify(r.facts)).not.toContain(person);
            expect(JSON.stringify(r.facts)).not.toMatch(/Zlatka|overCapacity|assignee|waitingOn/i);
            const row = await raw(r.id);
            expect([row.contentJson, row.factsJson]).toEqual([expect.stringMatching(/^v\d+:/), expect.stringMatching(/^v\d+:/)]);
            expect(JSON.stringify(row)).not.toMatch(/ferry|Billing/);
            const trail = JSON.stringify(await prisma.auditLog.findMany({ where: { tenantId: w.tenantId, entity: { startsWith: 'StatusReport' } } }));
            expect(trail).toContain(r.id);
            expect(trail).not.toMatch(/ferry|Billing|Sign-in page/);
        });
    });

    describe('a correction', () => {
        it('starts from the filed one, replaces it once filed, and both are read', async () => {
            const definitionId = await define('Corrected');
            const d = await draft(definitionId);
            await saveStatusReportTexts(member, d.id, { sections: [{ key: 'SUMMARY', text: 'Two are blocked.' }] }, 1, NOW);
            const first = await fileStatusReport(member, d.id, 2, NOW);
            // A day later: the figures are the filed ones, and may be filed as they are.
            const c = await correctStatusReport(owner, first.id, TOMORROW);
            expect(c).toMatchObject({ state: 'DRAFT', revision: 2, version: 1, name: 'Corrected', period: WEEK, facts: first.facts, factsReadAt: first.factsReadAt, figuresOutOfDate: false, corrects: { id: first.id, revision: 1, filed: true } });
            expect(textOf(c, 'SUMMARY')).toBe('Two are blocked.');
            // Until then the first one stands.
            expect(await getStatusReport(viewer, first.id, TOMORROW)).toMatchObject({ state: 'FILED', correction: { id: c.id, filed: false } });
            await expect(correctStatusReport(member, first.id, TOMORROW)).rejects.toMatchObject(conflict('REPORT_DRAFT_OPEN', { reportId: c.id }));
            await expect(correctStatusReport(member, c.id, TOMORROW)).rejects.toMatchObject(conflict('REPORT_NOT_FILED'));
            await expect(draft(definitionId)).rejects.toMatchObject(conflict('REPORT_DRAFT_OPEN', { reportId: c.id }));

            await saveStatusReportTexts(owner, c.id, { sections: [{ key: 'SUMMARY', text: 'One is blocked.' }] }, 1, TOMORROW);
            const second = await fileStatusReport(owner, c.id, 2, TOMORROW);
            expect(second).toMatchObject({ state: 'FILED', filedBy: 'owner', corrects: { id: first.id } });
            const replaced = await getStatusReport(viewer, first.id, TOMORROW);
            expect(replaced).toEqual({ ...first, state: 'REPLACED', correction: { id: second.id, revision: 2, filed: true } });
            await expect(correctStatusReport(member, first.id, TOMORROW)).rejects.toMatchObject(conflict('REPORT_REPLACED', { reportId: second.id }));
            const { reports } = await listStatusReports(viewer, p);
            expect(reports.filter((r) => r.definitionId === definitionId).map((r) => [r.revision, r.state, r.by])).toEqual([[2, 'FILED', 'owner'], [1, 'REPLACED', 'member']]);
            const [entry] = (await audits('STATUS_REPORT_FILED', second.id)) as Array<{ details: string | null }>;
            expect(entry!.details).toContain('corrected');
        });

        it('is one draft, also when two people start it at once; thrown away, the filed one can be corrected again', async () => {
            const first = await filed();
            const both = await Promise.allSettled([correctStatusReport(member, first.id, NOW), correctStatusReport(owner, first.id, NOW)]);
            expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
            const c = (both.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<StatusReportData>).value;
            await discardStatusReportDraft(member, c.id, 1);
            expect(await getStatusReport(member, first.id, NOW)).toEqual(first);
            await expect(correctStatusReport(member, first.id, NOW)).resolves.toMatchObject({ revision: 2 });
        });

        it('may read the project again, and then its figures age as any draft does', async () => {
            const first = await filed();
            const c = await correctStatusReport(member, first.id, TOMORROW);
            const fresh = await refreshStatusReportFigures(member, c.id, 1, TOMORROW);
            expect(fresh.facts.period.asOf).toBe('2031-03-18');
            const dayAfter = new Date('2031-03-19T09:00:00.000Z');
            expect((await getStatusReport(member, c.id, dayAfter)).figuresOutOfDate).toBe(true);
            await expect(fileStatusReport(member, c.id, 2, dayAfter)).rejects.toMatchObject(conflict('REPORT_FIGURES_OLD'));
        });
    });

    describe('what the database refuses a writer that skips the usecases', () => {
        const REFUSED = /REPORT_FILED/;

        it('any change or deletion of a filed report, as app_user and as the login role', async () => {
            const r = await filed();
            const before = await raw(r.id);
            const writes: Array<[string, (db: Pick<PrismaClient, '$executeRaw'>) => Promise<number>]> = [
                ['its name', (db) => db.$executeRaw`UPDATE "pm"."StatusReport" SET "name" = 'x' WHERE "id" = ${r.id}`],
                ['its texts', (db) => db.$executeRaw`UPDATE "pm"."StatusReport" SET "contentJson" = '{}' WHERE "id" = ${r.id}`],
                ['back to a draft', (db) => db.$executeRaw`UPDATE "pm"."StatusReport" SET "filedAt" = NULL, "filedByUserId" = NULL, "contentHash" = NULL WHERE "id" = ${r.id}`],
                ['who filed it', (db) => db.$executeRaw`UPDATE "pm"."StatusReport" SET "filedByUserId" = 'x' WHERE "id" = ${r.id}`],
                ['a re-wrap with another column', (db) => db.$executeRaw`UPDATE "pm"."StatusReport" SET "contentJson" = regexp_replace("contentJson", '^v[0-9]+:', 'v9:'), "version" = "version" + 1 WHERE "id" = ${r.id}`],
                ['nothing at all', (db) => db.$executeRaw`UPDATE "pm"."StatusReport" SET "name" = "name", "contentHash" = repeat('0', 64) WHERE "id" = ${r.id}`],
                ['its deletion', (db) => db.$executeRaw`DELETE FROM "pm"."StatusReport" WHERE "id" = ${r.id}`],
            ];
            for (const [what, write] of writes) {
                await expect([what, await asApp((db) => write(db as never)).then(() => 'passed', String)]).toEqual([what, expect.stringMatching(REFUSED)]);
                await expect([what, await write(prisma).then(() => 'passed', String)]).toEqual([what, expect.stringMatching(REFUSED)]);
            }
            expect(await raw(r.id)).toEqual(before);

            // One ciphertext for another is the key rotations' alone, and they are not `app_user`.
            const rewrap = (db: Pick<PrismaClient, '$executeRaw'>) => db.$executeRaw`UPDATE "pm"."StatusReport" SET "contentJson" = ${before.contentJson as string} WHERE "id" = ${r.id}`;
            await expect(asApp((db) => rewrap(db as never))).rejects.toThrow(REFUSED);
            await expect(rewrap(prisma)).resolves.toBe(1);
        });

        it('a report that starts filed, a correction of nothing filed, and a second one on a place that is taken', async () => {
            const d = await draft();
            const { id: _id, ...row } = await prisma.statusReport.findUniqueOrThrow({ where: { id: d.id } });
            const insert = (over: Record<string, unknown>) => asApp((db) => db.statusReport.create({ data: { ...row, ...over } }));
            const elsewhere = { periodTo: new Date('2031-03-15') };
            await expect(insert({ ...elsewhere, filedAt: NOW, filedByUserId: member.userId, contentHash: '0'.repeat(64) })).rejects.toThrow(/REPORT_STARTS_AS_DRAFT/);
            await expect(insert({ revision: 2 })).rejects.toThrow(/REPORT_CORRECTS_FILED/);
            await expect(insert({ ...elsewhere, revision: 2 })).rejects.toThrow(/REPORT_CORRECTS_FILED/);
            await expect(insert({})).rejects.toMatchObject({ code: 'P2002' });
            await fileStatusReport(member, d.id, 1, NOW);
            await expect(insert({ revision: 3 })).rejects.toThrow(/REPORT_CORRECTS_FILED/);
            await expect(insert({ revision: 2 })).resolves.toMatchObject({ revision: 2 });
        });

        it('a draft that changes what it is on, or is filed in part', async () => {
            const d = await draft();
            const set = (data: Record<string, unknown>) => asApp((db) => db.statusReport.updateMany({ where: { id: d.id }, data }));
            for (const data of [{ periodTo: new Date('2031-03-15') }, { revision: 2 }, { definitionId: weekly }, { name: 'x' }, { createdByUserId: 'x' }]) await expect(set(data)).rejects.toThrow(/REPORT_IDENTITY/);
            await expect(set({ filedAt: NOW })).rejects.toThrow(/StatusReport_filed_whole/);
            await expect(set({ filedAt: NOW, filedByUserId: member.userId, contentHash: 'short' })).rejects.toThrow(/StatusReport_content_hash_shape/);
            await expect(asApp((db) => db.$executeRaw`UPDATE "pm"."StatusReport" SET "contentJson" = '{"v":1}' WHERE "id" = ${d.id}`)).rejects.toThrow(/StatusReport_content_ciphertext/);
            await expect(asApp((db) => db.$executeRaw`UPDATE "pm"."StatusReport" SET "factsJson" = '{"v":1}' WHERE "id" = ${d.id}`)).rejects.toThrow(/StatusReport_facts_ciphertext/);
            const { id: _id, ...row } = await prisma.statusReport.findUniqueOrThrow({ where: { id: d.id } });
            await expect(asApp((db) => db.statusReport.create({ data: { ...row, periodTo: new Date('2031-03-01') } }))).rejects.toThrow(/StatusReport_period_order/);
            // A definition of one project cannot carry a report of another.
            await expect(asApp((db) => db.statusReport.create({ data: { ...row, projectId: w.otherProjectId, periodTo: new Date('2031-03-15') } }))).rejects.toMatchObject({ code: 'P2003' });
        });

        it('the deletion of a definition, and one without a name, a section or its archiver', async () => {
            await expect(asApp((db) => db.statusReportDefinition.deleteMany({ where: { id: weekly } }))).rejects.toThrow(/permission denied/i);
            await expect(prisma.statusReportDefinition.delete({ where: { id: weekly } })).rejects.toThrow();
            const set = (data: Record<string, unknown>) => asApp((db) => db.statusReportDefinition.updateMany({ where: { id: weekly }, data }));
            await expect(set({ name: '' })).rejects.toThrow(/StatusReportDefinition_name_length/);
            await expect(set({ sections: [] })).rejects.toThrow(/StatusReportDefinition_sections_count/);
            await expect(set({ archivedAt: NOW })).rejects.toThrow(/StatusReportDefinition_archived_whole/);
        });
    });

    describe('who reads and writes', () => {
        /** Every door, as one list of outcomes. */
        const doors = async (ctx: RequestContext, reportId: string, draftId: string) => {
            const input = { name: 'Theirs', frequency: 'WEEKLY' as const, sections: ['SUMMARY' as const], ownerUserId: null };
            const calls: Array<[string, () => Promise<unknown>]> = [
                ['definitions', () => listStatusReportDefinitions(ctx, p, NOW)],
                ['reports', () => listStatusReports(ctx, p)],
                ['report', () => getStatusReport(ctx, reportId, NOW)],
                ['pdf', () => exportStatusReportPdf(ctx, reportId, 'en', NOW)],
                ['define', () => createStatusReportDefinition(ctx, p, input, NOW)],
                ['redefine', () => updateStatusReportDefinition(ctx, p, weekly, input, 1, NOW)],
                ['archive', () => setStatusReportDefinitionArchived(ctx, p, weekly, true, NOW)],
                ['draft', () => draftStatusReport(ctx, p, { definitionId: weekly, from: '2031-03-01', to: '2031-03-02' }, NOW)],
                ['write', () => saveStatusReportTexts(ctx, draftId, { sections: [{ key: 'SUMMARY', text: 'x' }] }, 1, NOW)],
                ['figures', () => refreshStatusReportFigures(ctx, draftId, 1, NOW)],
                ['file', () => fileStatusReport(ctx, draftId, 1, NOW)],
                ['correct', () => correctStatusReport(ctx, reportId, NOW)],
                ['discard', () => discardStatusReportDraft(ctx, draftId, 1)],
            ];
            const out: Record<string, unknown> = {};
            for (const [name, call] of calls) out[name] = await call().then(() => 200, (e: { status?: number }) => e.status ?? String(e));
            return out;
        };
        const READS = ['definitions', 'reports', 'report', 'pdf'];
        const all = (read: number, write: number) => Object.fromEntries(['definitions', 'reports', 'report', 'pdf', 'define', 'redefine', 'archive', 'draft', 'write', 'figures', 'file', 'correct', 'discard'].map((d) => [d, READS.includes(d) ? read : write]));
        let r: StatusReportData;
        let d: StatusReportData;
        beforeAll(async () => {
            r = await filed();
            d = await draft();
        });

        it('a viewer reads, a guest does neither, and another workspace finds nothing', async () => {
            expect(await doors(viewer, r.id, d.id)).toEqual(all(200, 403));
            expect(await doors(w.as('guest'), r.id, d.id)).toEqual(all(403, 403));
            expect(await doors(stranger, r.id, d.id)).toEqual(all(404, 404));
            expect(await getStatusReport(member, d.id, NOW)).toEqual(d);
        });

        it('nobody but a signed-in person does either, whatever keys they hold', async () => {
            for (const [who, over] of [
                ['an API key', { apiKeyId: 'key_1', apiKeyModuleLimits: { PM: { projectIds: null } } }],
                ['an agent', { agentId: 'agent_1' }],
                ['a job', { actorType: 'JOB' as const }],
            ] as const) {
                expect([who, await doors({ ...owner, ...over } as RequestContext, r.id, d.id)]).toEqual([who, all(403, 403)]);
                await expect(getStatusReport({ ...owner, ...over } as RequestContext, r.id, NOW)).rejects.toMatchObject({ details: { reason: 'NOT_A_PERSON' } });
            }
        });

        it('SQL answers one workspace alone, and nobody without the module', async () => {
            const counts = (ctx: RequestContext) => runInPmContext(ctx, async (db) => [await db.statusReport.count(), await db.statusReportDefinition.count()]);
            expect(await counts(stranger)).toEqual([0, 0]);
            expect(Math.min(...(await counts(member)))).toBeGreaterThan(1);
            const where = { where: { tenantId: w.tenantId } };
            expect((await asApp((db) => db.statusReport.deleteMany({ where: { id: d.id } }), stranger)).count).toBe(0);
            expect((await asApp((db) => db.statusReport.updateMany({ ...where, data: { version: 9 } }), stranger)).count).toBe(0);
            expect((await asApp((db) => db.statusReportDefinition.updateMany({ ...where, data: { name: 'Hijacked' } }), stranger)).count).toBe(0);
            await expect(asApp((db) => db.statusReportDefinition.create({ data: { tenantId: w.tenantId, projectId: p, name: 'Planted', frequency: 'WEEKLY', sections: ['SUMMARY'], createdByUserId: 'x' } }), stranger)).rejects.toThrow(/row-level security/);
            // A definition of one's own workspace on another's project.
            await expect(asApp((db) => db.statusReportDefinition.create({ data: { tenantId: w2.tenantId, projectId: p, name: 'Planted', frequency: 'WEEKLY', sections: ['SUMMARY'], createdByUserId: 'x' } }), stranger)).rejects.toMatchObject({ code: 'P2003' });
            const without = await prisma.$transaction(async (tx) => {
                await tx.$executeRaw`SELECT set_config('app.tenant_id', ${w.tenantId}, true), set_config('app.held_modules', '', true)`;
                await tx.$executeRawUnsafe('SET LOCAL ROLE app_user');
                return [await tx.statusReport.count(), await tx.statusReportDefinition.count()];
            });
            expect(without).toEqual([0, 0]);
        });
    });

    describe('the PDF', () => {
        it('says what the page says, in the reader’s language, and is recorded', async () => {
            const definitionId = await define('Седмичен отчет');
            const d = await draft(definitionId);
            await saveStatusReportTexts(member, d.id, { sections: [{ key: 'SUMMARY', text: 'Договорът още го няма.' }] }, 1, NOW);
            await expect(exportStatusReportPdf(member, d.id, 'en', NOW)).rejects.toMatchObject(conflict('REPORT_NOT_FILED'));
            const r = await fileStatusReport(member, d.id, 2, NOW);
            const { filename, body } = await exportStatusReportPdf(viewer, r.id, 'en', NOW);
            expect(filename).toBe('status-report-plt-2031-03-16.pdf');
            const text = (await readPdf(body)).text.replace(/\s+/g, ' ');
            for (const said of ['Седмичен отчет', 'Договорът още го няма.', 'Platform', 'Billing', 'Contract', 'Sign-in page', r.contentHash!.slice(0, 16)]) expect(text).toContain(said);
            expect(text).not.toMatch(/Zlatka|modules\.pm|statusReports\.|\{\w+\}/);
            expect(text).not.toMatch(/confidential|compliance/i); // often made for a client (#6818)
            const bg = (await readPdf((await exportStatusReportPdf(viewer, r.id, 'bg', NOW)).body)).text;
            expect(bg).toMatch(/Рискове/);
            expect(bg).not.toMatch(/Slipped|Risks|modules\.pm/);
            const exported = await audits('STATUS_REPORT_PDF_EXPORTED', r.id);
            expect(exported).toHaveLength(2);
            expect(JSON.stringify(exported)).not.toContain('Договорът');

            // Replaced, it says so, and is read all the same.
            const c = await correctStatusReport(member, r.id, NOW);
            await fileStatusReport(member, c.id, 1, NOW);
            expect((await readPdf((await exportStatusReportPdf(viewer, r.id, 'en', NOW)).body)).text).toMatch(/replaced/i);
            expect((await readPdf((await exportStatusReportPdf(viewer, c.id, 'en', NOW)).body)).text).toMatch(/replaces/i);
        });

        it('writes its times by the clock its days are of, and names the zone', async () => {
            // Half past four in the afternoon of the 17th in UTC is half past one of the 18th in Tokyo.
            const LATE = new Date('2031-03-17T16:30:00.000Z');
            await setTeamWorkingCalendar(owner, w.otherTeamId, { timeZone: 'Asia/Tokyo', workingWeekdays: [1, 2, 3, 4, 5] } as never);
            const definitionId = await define('Edge weekly', w.otherProjectId);
            const d = await draftStatusReport(member, w.otherProjectId, { definitionId, ...WEEK }, LATE);
            const r = await fileStatusReport(member, d.id, d.version, LATE);
            expect(r.facts.period).toMatchObject({ asOf: '2031-03-18', timeZone: 'Asia/Tokyo' });
            const pdf = async (locale: 'en' | 'bg') => (await readPdf((await exportStatusReportPdf(viewer, r.id, locale, LATE)).body)).text.replace(/\s+/g, ' ');
            const text = await pdf('en');
            expect(text).toContain('18 Mar 2031, 01:30');
            expect(text).toContain('All times are in the Asia/Tokyo time zone.');
            expect(text).not.toMatch(/16:30|UTC/);
            expect(await pdf('bg')).toContain('Всички часове са в часовата зона Asia/Tokyo.');
            expect((await listStatusReports(viewer, w.otherProjectId)).timeZone).toBe('Asia/Tokyo');
        });
    });

    describe('the list', () => {
        it('is read page by page, the last drafted first, without what a report says', async () => {
            const everything = await listStatusReports(viewer, p, {});
            expect(everything.reports.length).toBeGreaterThan(5);
            const paged: string[] = [];
            let cursor: string | undefined;
            do {
                const page = await listStatusReports(viewer, p, { limit: 4, cursor });
                expect(page.reports.length).toBeLessThanOrEqual(4);
                paged.push(...page.reports.map((r) => r.id));
                cursor = page.nextCursor ?? undefined;
            } while (cursor && paged.length < 200);
            const ids = (await prisma.statusReport.findMany({ where: { tenantId: w.tenantId, projectId: p }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true } })).map((r) => r.id);
            expect(paged).toEqual(ids);
            expect(JSON.stringify(everything)).not.toMatch(/Billing|facts|sections/);
            await expect(listStatusReports(viewer, p, { cursor: 'bm9wZQ' })).rejects.toMatchObject({ status: 400, details: { reason: 'CURSOR_INVALID' } });
        });
    });

    describe('the routes and the pages', () => {
        const base = () => `http://localhost/api/t/${w.tenantId}/pm`;
        type Handler = (req: NextRequest, args: { params: Promise<Record<string, string>> }) => Promise<Response>;
        const call = async (ctx: RequestContext, load: () => Promise<unknown>, method: string, params: Record<string, string>, { body, version, query = '' }: { body?: unknown; version?: number; query?: string } = {}) => {
            mockCtx = ctx;
            const handler = ((await load()) as Record<string, Handler>)[method]!;
            const headers = { 'content-type': 'application/json', ...(version === undefined ? {} : { 'if-match': `"${version}"` }) };
            return handler(new NextRequest(`${base()}/x${query}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), { params: Promise.resolve({ tenantSlug: w.tenantId, ...params }) });
        };
        const definitions = () => import('@/app/api/t/[tenantSlug]/pm/projects/[projectId]/status-report-definitions/route');
        const definition = () => import('@/app/api/t/[tenantSlug]/pm/projects/[projectId]/status-report-definitions/[definitionId]/route');
        const archive = () => import('@/app/api/t/[tenantSlug]/pm/projects/[projectId]/status-report-definitions/[definitionId]/archive/route');
        const reports = () => import('@/app/api/t/[tenantSlug]/pm/projects/[projectId]/status-reports/route');
        const report = () => import('@/app/api/t/[tenantSlug]/pm/status-reports/[reportId]/route');
        const figures = () => import('@/app/api/t/[tenantSlug]/pm/status-reports/[reportId]/figures/route');
        const file = () => import('@/app/api/t/[tenantSlug]/pm/status-reports/[reportId]/file/route');
        const correct = () => import('@/app/api/t/[tenantSlug]/pm/status-reports/[reportId]/correct/route');
        const pdf = () => import('@/app/api/t/[tenantSlug]/pm/status-reports/[reportId]/pdf/route');
        const DAY = 86_400_000;
        const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString().slice(0, 10);

        it('take a report from its definition to its correction', async () => {
            const input = { name: 'By route', frequency: 'WEEKLY', sections: ['SUMMARY', 'DONE'], ownerUserId: null };
            const inProject = { projectId: p };
            const created = await call(member, definitions, 'POST', inProject, { body: input });
            expect(created.status).toBe(201);
            const { id: definitionId } = (await created.json()) as { id: string };
            const one = { ...inProject, definitionId };
            expect((await call(member, definition, 'PUT', one, { body: input })).status).toBe(428);
            expect((await call(member, definition, 'PUT', one, { body: { ...input, sections: ['DONE'] }, version: 1 })).status).toBe(200);
            expect((await call(member, archive, 'POST', one, { body: { archived: true } })).status).toBe(200);
            expect((await call(member, archive, 'POST', one, { body: { archived: false } })).status).toBe(200);
            expect(((await (await call(viewer, definitions, 'GET', inProject)).json()) as { definitions: Array<{ id: string }> }).definitions.map((d) => d.id)).toContain(definitionId);

            const drafted = await call(member, reports, 'POST', inProject, { body: { definitionId, from: ago(8), to: ago(2) } });
            expect(drafted.status).toBe(201);
            const { id } = (await drafted.json()) as StatusReportData;
            const its = { reportId: id };
            const text = { sections: [{ key: 'DONE', text: 'Much.' }] };
            expect((await call(member, report, 'PUT', its, { body: text })).status).toBe(428);
            expect((await call(member, report, 'PUT', its, { body: text, version: 1 })).status).toBe(200);
            expect((await call(member, figures, 'POST', its, { version: 2 })).status).toBe(200);
            expect((await call(viewer, pdf, 'GET', its)).status).toBe(409);
            expect((await call(member, file, 'POST', its)).status).toBe(428);
            const done = await call(member, file, 'POST', its, { version: 3 });
            expect([done.status, await done.json()]).toEqual([200, expect.objectContaining({ state: 'FILED', sections: [{ key: 'DONE', text: 'Much.' }] })]);
            const late = await call(member, report, 'PUT', its, { body: text, version: 4 });
            expect([late.status, await late.text()]).toEqual([409, expect.stringContaining('REPORT_FILED')]);
            expect((await call(member, report, 'DELETE', its, { version: 4 })).status).toBe(409);

            const shown = await call(viewer, pdf, 'GET', its);
            expect([shown.status, shown.headers.get('content-type'), shown.headers.get('cache-control')]).toEqual([200, 'application/pdf', 'no-store']);
            const next = await call(member, correct, 'POST', its);
            expect(next.status).toBe(201);
            const correction = { reportId: ((await next.json()) as StatusReportData).id };
            expect((await call(member, report, 'DELETE', correction, { version: 1 })).status).toBe(204);
            expect((await call(viewer, report, 'GET', correction)).status).toBe(404);
            expect(((await (await call(viewer, reports, 'GET', inProject, { query: '?limit=1' })).json()) as { reports: unknown[] }).reports).toHaveLength(1);
        });

        it('refuse what is not theirs or not a request', async () => {
            const r = await filed();
            const its = { reportId: r.id };
            expect((await call(w.as('guest'), report, 'GET', its)).status).toBe(403);
            expect((await call(w.as('guest'), definitions, 'GET', { projectId: p })).status).toBe(403);
            expect((await call(viewer, correct, 'POST', its)).status).toBe(403);
            const theirs = await call(stranger, report, 'GET', its);
            expect([theirs.status, await theirs.text()]).toEqual([404, expect.not.stringContaining('Platform')]);
            for (const [load, body] of [
                [reports, { definitionId: weekly, from: 'soon', to: ago(1) }],
                [reports, { definitionId: weekly, from: ago(3), to: ago(1), figures: {} }],
                [definitions, { name: 'x', frequency: 'HOURLY', sections: ['SUMMARY'], ownerUserId: null }],
                [definitions, { name: 'x', frequency: 'WEEKLY', sections: [], ownerUserId: null }],
                [definitions, { name: '<b></b>', frequency: 'WEEKLY', sections: ['SUMMARY'], ownerUserId: null }],
                [definitions, { name: 'x', frequency: 'WEEKLY', sections: ['SUMMARY'], ownerUserId: null, recipients: ['a@example.com'] }],
            ] as const) expect([JSON.stringify(body), (await call(member, load, 'POST', { projectId: p }, { body })).status]).toEqual([JSON.stringify(body), 400]);
        });

        it('the pages open for whoever may read, under their own project alone', async () => {
            const r = await filed();
            mockCtx = viewer;
            expect(await statusReportsPageContext(w.tenantId, 'plt', r.id)).toMatchObject({ project: { id: p, key: 'PLT' }, canWrite: false });
            mockCtx = member;
            expect(await statusReportsPageContext(w.tenantId, 'PLT')).toMatchObject({ canWrite: true, viewerId: member.userId });
            await expect(statusReportsPageContext(w.tenantId, 'MOB', r.id)).rejects.toThrow('NEXT_NOT_FOUND');
            await expect(statusReportsPageContext(w.tenantId, 'PLT', 'nope')).rejects.toThrow('NEXT_NOT_FOUND');
            mockCtx = w.as('guest');
            await expect(statusReportsPageContext(w.tenantId, 'PLT')).rejects.toThrow('NEXT_NOT_FOUND');
            mockCtx = stranger;
            await expect(statusReportsPageContext(w2.tenantId, 'PLT', r.id)).rejects.toThrow('NEXT_NOT_FOUND');
        });
    });

    it("an archived project's reports are read and not written; a purged project takes filed ones with it", async () => {
        const { id: q } = await createProject(owner, { teamId: w.teamId, name: 'Closing', keyPrefix: 'CLO' });
        const definitionId = await define('Last words', q);
        const open = await draftStatusReport(member, q, { definitionId, ...WEEK }, NOW);
        const done = await fileStatusReport(member, (await draftStatusReport(member, q, { definitionId, from: '2031-03-03', to: '2031-03-09' }, NOW)).id, 1, NOW);
        await setProjectArchived(owner, q, true);
        expect(await getStatusReport(viewer, done.id, NOW)).toMatchObject({ projectArchived: true, state: 'FILED' });
        expect((await exportStatusReportPdf(viewer, done.id, 'en', NOW)).body.length).toBeGreaterThan(1000);
        for (const write of [
            () => define('More', q),
            () => setStatusReportDefinitionArchived(member, q, definitionId, true, NOW),
            () => draftStatusReport(member, q, { definitionId, from: '2031-03-01', to: '2031-03-02' }, NOW),
            () => saveStatusReportTexts(member, open.id, { sections: [{ key: 'SUMMARY', text: 'x' }] }, 1, NOW),
            () => refreshStatusReportFigures(member, open.id, 1, NOW),
            () => fileStatusReport(member, open.id, 1, NOW),
            () => correctStatusReport(member, done.id, NOW),
            () => discardStatusReportDraft(member, open.id, 1),
        ]) await expect(write()).rejects.toMatchObject({ status: 409 });

        await deleteProject(owner, q);
        await expect(getStatusReport(viewer, done.id, NOW)).rejects.toMatchObject({ status: 404 });
        expect(await prisma.statusReport.count({ where: { projectId: q } })).toBe(2);
        const later = new Date(Date.now() + (WORK_ITEM_PURGE_DAYS + 1) * 86_400_000);
        await purgeWorkspaceWorkItems(await buildTenantSystemJobContext({ tenantId: w.tenantId, job: 'pm-work-item-purge' }), later);
        expect([await prisma.project.count({ where: { id: q } }), await prisma.statusReport.count({ where: { projectId: q } }), await prisma.statusReportDefinition.count({ where: { projectId: q } })]).toEqual([0, 0, 0]);
    });

    it("a rotation of the workspace's key reaches a filed report and changes nothing it says", async () => {
        await ensureTenantDek(w.tenantId);
        const d = await draft();
        await saveStatusReportTexts(member, d.id, { sections: [{ key: 'SUMMARY', text: 'Sealed.' }] }, 1, NOW);
        const before = await fileStatusReport(member, d.id, 2, NOW);
        const sealed = await raw(d.id);
        expect([sealed.contentJson, sealed.factsJson]).toEqual([expect.stringMatching(/^v2:/), expect.stringMatching(/^v2:/)]);
        const by = { tenantId: w.tenantId, initiatedByUserId: owner.userId };
        await rotateTenantDek(by);
        await elapseDekHold(prisma, w.tenantId);
        expect(await runTenantDekRotation(by)).toMatchObject({ totalErrors: 0, previousEncryptedDekCleared: true });
        const again = await raw(d.id);
        expect([again.contentJson === sealed.contentJson, again.factsJson === sealed.factsJson]).toEqual([false, false]);
        expect({ ...again, contentJson: null, factsJson: null }).toEqual({ ...sealed, contentJson: null, factsJson: null });
        expect(await getStatusReport(member, d.id, NOW)).toEqual(before);
    });

    it('the audit chain verifies over all of it', async () => {
        expect((await verifyAuditChain(w.tenantId)).valid).toBe(true);
    });

    // Last: it empties the workspace.
    it('the purge of a deleted workspace takes its filed reports with it', async () => {
        const where = { where: { tenantId: w.tenantId } };
        expect(await prisma.statusReport.count({ where: { tenantId: w.tenantId, filedAt: { not: null } } })).toBeGreaterThan(0);
        await expect(prisma.statusReport.deleteMany(where)).rejects.toThrow(/REPORT_FILED/);
        await prisma.tenant.update({ where: { id: w.tenantId }, data: { deletedAt: new Date() } });
        await purgeSoftDeletedTenants({ tenantId: w.tenantId });
        expect([await prisma.statusReport.count(where), await prisma.statusReportDefinition.count(where)]).toEqual([0, 0]);
    });
});
