/**
 * The PM module's timeline and its change of dates (Islestone module A15),
 * against a real database, as `app_user`:
 *
 * The read (`getWorkItemTimeline`):
 *   - a project's timeline holds its items, a visible item outside the scope
 *     that a blocks relation reaches as a read-only context row, a relation
 *     to a deleted item counted and never named, a cancelled item shown but
 *     not scheduled, and no engine result: the computation over the answer
 *     makes the chain the critical path and the project's due date missed;
 *   - a cycle's, a project's and any other filter's scope is the list's own;
 *   - an item counts on its team's working calendar, holidays included;
 *   - a scope over 5,000 items is refused with the count, never cut;
 *   - a guest and a person with no role in the module are refused, another
 *     workspace sees nothing, and the read writes no audit row;
 *   - the route answers the compact form of exactly the usecase's read.
 *
 * The change of dates (`rescheduleWorkItems`):
 *   - what the browser plans over the read is what the server accepts: the
 *     chain moves together and no blocker conflict is left;
 *   - one versioned write per item (`sortKey` untouched), one audit entry per
 *     item with the old and new dates and one summary, one change notice and
 *     one bell per item's watcher;
 *   - all or nothing: every refusal leaves every row as it was;
 *   - two overlapping changes at once: no deadlock, one applies, the other is
 *     refused for the versions it read.
 *
 * Islestone's `tests/integration/work-item-timeline.test.ts` and
 * `work-item-reschedule.test.ts`, same licensor.
 */
import { NextRequest } from 'next/server';
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import type { RequestContext } from '@/app-layer/types';

let mockCtx: RequestContext;
jest.mock('@/app-layer/context', () => ({ ...jest.requireActual('@/app-layer/context'), getTenantCtx: async () => mockCtx }));

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { DB_AVAILABLE } from './db-helper';
import { fromEpochDay, isoWeekday, todayIn } from '@/app-layer/domain/pm/schedule/calendar';
import { createCycle, setWorkItemCycle } from '@/app-layer/usecases/pm/cycle';
import { setTypeField } from '@/app-layer/usecases/pm/field-set';
import { createMilestone, setWorkItemMilestone } from '@/app-layer/usecases/pm/milestone';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, deleteWorkItem, listWorkItems, setWorkItemState } from '@/app-layer/usecases/pm/work-item';
import { addWatcher } from '@/app-layer/usecases/pm/work-item-collab';
import { addWorkItemRelation } from '@/app-layer/usecases/pm/work-item-relations';
import { rescheduleWorkItems, type RescheduleDates } from '@/app-layer/usecases/pm/work-item-reschedule';
import { getWorkItemTimeline } from '@/app-layer/usecases/pm/work-item-timeline';
import { createWorkItemType, listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { addTeamHolidays, setTeamWorkingCalendar } from '@/app-layer/usecases/pm/working-calendar';
import { verifyAuditChain } from '@/lib/audit';
import { env } from '@/env';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { planDateChange } from '@/lib/pm/work-items/reschedule';
import { computeTimelineSchedule, scheduleTimeline, TIMELINE_ITEM_LIMIT, type TimelineData } from '@/lib/pm/work-items/timeline';
import { decodeTimeline, encodeTimeline, type TimelineWire } from '@/lib/pm/work-items/timeline-wire';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-tl-a-${SUITE}`;
const B = `pm-tl-b-${SUITE}`;
const ORG = `pm-tl-org-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

function as(key: string, pmRole: string | null = 'MEMBER', inflectRole: Role = 'EDITOR', tenantId = A) {
    const moduleRoles = pmRole ? { PM: pmRole } : {};
    return makeRequestContext(inflectRole, {
        tenantId,
        tenantSlug: tenantId,
        userId: users[key],
        heldModules: ['PM'],
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
    });
}
const owner = () => as('owner', 'OWNER', 'OWNER');

const reason = (p: Promise<unknown>) =>
    p.then(
        () => 'done',
        (e: { details?: { reason?: string }; status?: number; message: string }) => `${e.status} ${e.details?.reason ?? e.message}`,
    );

/** The first Monday at least three weeks after today: every planned date is after today. */
const BASE = (() => {
    let d = todayIn('UTC', new Date()) + 21;
    while (isoWeekday(d) !== 1) d += 1;
    return d;
})();
const day = (offset: number) => fromEpochDay(BASE + offset);
const WORKSPACE_TZ = (env.NOTIFICATIONS_TZ as string | undefined) || 'UTC';

describeFn('the PM timeline', () => {
    let teamId = '';
    let otherTeamId = '';
    let projectId = '';
    let otherProjectId = '';
    let typeId = '';
    const ids: Record<string, string> = {};
    const stateOf = async (category: 'CANCELLED' | 'DONE' | 'STARTED') => (await prisma.workflowState.findFirstOrThrow({ where: { tenantId: A, teamId, category, archivedAt: null } })).id;

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const key of ['owner', 'ana', 'boris', 'ownerB']) {
            const email = `pm-tl-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
        }
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.owner!, role: 'OWNER' } });
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.ana!, role: 'EDITOR' } });
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.boris!, role: 'EDITOR' } });
        await prisma.tenantMembership.create({ data: { tenantId: B, userId: users.ownerB!, role: 'OWNER' } });
        teamId = (await createTeam(owner(), { name: 'Core' })).id;
        otherTeamId = (await createTeam(owner(), { name: 'Edge' })).id;
        typeId = (await listWorkItemTypes(owner()))[0]!.id;
        // The project is due on Thursday of the second week; the chain finishes on Friday.
        projectId = (await createProject(owner(), { teamId, name: 'Platform', keyPrefix: 'TLP', dueDate: day(10) })).id;
        otherProjectId = (await createProject(owner(), { teamId: otherTeamId, name: 'Mobile', keyPrefix: 'TLM' })).id;

        const mk = async (title: string, extra: Record<string, unknown> = {}) => {
            ids[title] = (await createWorkItem(owner(), { projectId, typeId, title, ...extra })).id;
        };
        await mk('A', { startDate: day(0), dueDate: day(1) });
        await mk('B', { startDate: day(2), dueDate: day(4) });
        await mk('C', { startDate: day(7), dueDate: day(11) });
        await mk('Free', { startDate: day(0), dueDate: day(0) });
        await mk('Undated');
        await mk('Gone');
        await mk('Dropped', { startDate: day(0), dueDate: day(0) });
        await mk('X', { projectId: otherProjectId, startDate: day(-7), dueDate: day(-7) });
        for (const [from, to] of [['A', 'B'], ['B', 'C'], ['X', 'A'], ['Gone', 'C'], ['Dropped', 'C']] as const) {
            await addWorkItemRelation(owner(), ids[from]!, { type: 'BLOCKS', toId: ids[to]! });
        }
        await deleteWorkItem(owner(), ids.Gone!);
        await setWorkItemState(owner(), ids.Dropped!, { stateId: await stateOf('CANCELLED') });
        await setTeamWorkingCalendar(owner(), otherTeamId, { timeZone: 'Asia/Tokyo', workingWeekdays: [1, 2, 3, 4, 5, 6] });
        await addTeamHolidays(owner(), otherTeamId, { holidays: [{ day: day(3), name: 'Founders' }] });
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
        await prisma.workItem.updateMany({ where: { tenantId: { in: [A, B] } }, data: { assigneeId: null, waitingOnUserId: null, cycleId: null, milestoneId: null } });
        await prisma.notification.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    const byTitle = (t: TimelineData, title: string) => t.rows.find((r) => r.title === title)!;
    const scopeTitles = (t: TimelineData) => t.rows.filter((r) => !r.context).map((r) => r.title).sort();
    const read = async (path: string, mod: Promise<Record<string, unknown>>, init?: ConstructorParameters<typeof NextRequest>[1]) => {
        const handler = (await mod)[init?.method ?? 'GET'] as (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
        return handler(new NextRequest(`http://localhost/api/t/${A}/pm/work-items/${path}`, init), { params: Promise.resolve({ tenantSlug: A }) });
    };

    describe('the read', () => {
        it("a project's: its items, a context row, a hidden relation counted, a cancelled item unscheduled, the critical path and the missed due date", async () => {
            const audited = await prisma.auditLog.count({ where: { tenantId: A } });
            const t = await getWorkItemTimeline(as('ana'), { projectId });
            expect(scopeTitles(t)).toEqual(['A', 'B', 'C', 'Dropped', 'Free', 'Undated']);
            // X is in another project the member sees: read-only context, on its own team's calendar.
            expect(byTitle(t, 'X')).toMatchObject({ context: true, key: expect.stringMatching(/^TLM-\d+$/) });
            // The relation from the deleted item is counted, never named.
            expect(t.hiddenDependencies).toBe(1);
            expect(t.omittedContextRows).toBe(0);
            expect(t.rows.some((r) => r.id === ids.Gone)).toBe(false);
            const pair = (a: string, b: string) => `${ids[a]}>${ids[b]}`;
            expect(t.edges.map((e) => `${e.fromId}>${e.toId}`).sort()).toEqual([pair('A', 'B'), pair('B', 'C'), pair('Dropped', 'C'), pair('X', 'A')].sort());
            expect(t.projects.find((p) => p.id === projectId)).toMatchObject({ dueDate: day(10), keyPrefix: 'TLP', archived: false });
            expect(t.asOf).toBe(fromEpochDay(todayIn(WORKSPACE_TZ, new Date())));
            expect(t).not.toHaveProperty('schedule');

            const schedule = computeTimelineSchedule(t);
            if (!schedule.ok) throw new Error('expected a schedule');
            const s = new Map(schedule.items.map((i) => [i.id, i]));
            expect(s.has(ids.Dropped!)).toBe(false);
            expect(['A', 'B', 'C'].map((k) => s.get(ids[k]!)!.critical)).toEqual([true, true, true]);
            expect(s.get(ids.Free!)!.critical).toBe(false);
            expect(s.get(ids.C!)).toMatchObject({ conflicts: ['MISSES_PROJECT_DUE_DATE'], lateDays: 1 });
            expect(s.get(ids.Undated!)!.unscheduled).toBe(true);
            // A read is not audited.
            expect(await prisma.auditLog.count({ where: { tenantId: A } })).toBe(audited);
        });

        it("an item counts on its team's calendar: its weekdays, its holidays, its zone", async () => {
            const t = await getWorkItemTimeline(as('ana'), { projectId });
            const x = byTitle(t, 'X');
            const cal = t.calendars.find((c) => c.id === x.calendarId)!;
            expect(cal).toMatchObject({ teamId: otherTeamId, timeZone: 'Asia/Tokyo', workingWeekdays: [1, 2, 3, 4, 5, 6], holidays: [day(3)] });
            expect(byTitle(t, 'A').calendarId).not.toBe(cal.id);
            expect(t.calendars.find((c) => c.id === byTitle(t, 'A').calendarId)).toMatchObject({ teamId: null, timeZone: WORKSPACE_TZ });
            // An item that started is read on the day it was in its calendar's zone.
            const started = (await createWorkItem(owner(), { projectId: otherProjectId, typeId, title: 'Zone' })).id;
            await prisma.workItem.update({ where: { id: started }, data: { startedAt: new Date('2026-03-01T20:00:00Z') } });
            expect(byTitle(await getWorkItemTimeline(as('ana'), { projectId: otherProjectId, q: 'Zone' }), 'Zone').actualStart).toBe('2026-03-02');
            await deleteWorkItem(owner(), started);
        });

        it('holds the items the list holds, under a cycle, a milestone, a search and a state', async () => {
            const cycle = await createCycle(owner(), { teamId, startsOn: day(0), endsOn: day(13) });
            await setWorkItemCycle(owner(), ids.A!, { cycleId: cycle.id });
            const milestone = await createMilestone(owner(), projectId, { name: 'Beta', dueDate: day(4) });
            await setWorkItemMilestone(owner(), ids.C!, { milestoneId: milestone.id });
            const inCycle = await getWorkItemTimeline(as('ana'), { cycleId: cycle.id });
            expect(scopeTitles(inCycle)).toEqual(['A']);
            // Its neighbours in the chain are context, from outside the cycle.
            expect(inCycle.rows.filter((r) => r.context).map((r) => r.title).sort()).toEqual(['B', 'X']);
            for (const filters of [{ cycleId: cycle.id }, { milestoneId: milestone.id }, { projectId, q: 'Free' }, { projectId, stateCategory: 'UNSTARTED,BACKLOG' }, { projectId: otherProjectId, assigneeId: 'none' }]) {
                const t = await getWorkItemTimeline(as('ana'), filters);
                const list = await listWorkItems(as('ana'), { ...filters, limit: 100 });
                expect(scopeTitles(t)).toEqual(list.items.map((i) => i.title).sort());
            }
            // The milestone's due date is a deadline of its own.
            const t = await getWorkItemTimeline(as('ana'), { projectId });
            expect(t.milestones).toEqual([expect.objectContaining({ id: milestone.id, name: 'Beta', dueDate: day(4) })]);
            const schedule = computeTimelineSchedule(t);
            if (!schedule.ok) throw new Error('expected a schedule');
            expect(schedule.items.find((i) => i.id === ids.C)!.conflicts).toEqual(expect.arrayContaining(['MISSES_MILESTONE_DUE_DATE', 'MISSES_PROJECT_DUE_DATE']));
            await setWorkItemMilestone(owner(), ids.C!, { milestoneId: null });
        });

        it('a guest and a person with no role are refused, audited; another workspace sees nothing', async () => {
            expect(await reason(getWorkItemTimeline(as('boris', 'GUEST'), { projectId }))).toMatch(/^403/);
            expect(await reason(getWorkItemTimeline(as('boris', null), { projectId }))).toMatch(/^403/);
            expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'AUTHZ_DENIED', userId: users.boris } })).toBeGreaterThanOrEqual(2);
            // A guest's context that no listed request made (8.4f) sees no project whatever keys it holds, so no item and no relation.
            const guest = { ...as('boris', 'GUEST'), appPermissions: as('boris', 'VIEWER').appPermissions };
            expect(await getWorkItemTimeline(guest, { projectId })).toMatchObject({ rows: [], edges: [], projects: [], hiddenDependencies: 0 });
            expect(await getWorkItemTimeline(as('ownerB', 'OWNER', 'OWNER', B), { projectId })).toMatchObject({ rows: [], edges: [], projects: [], milestones: [], hiddenDependencies: 0 });
        });

        it('a scope over 5,000 items is refused with the count; a narrower filter is read', async () => {
            const big = (await createProject(owner(), { teamId, name: 'Backlog', keyPrefix: 'TLB' })).id;
            const state = await prisma.workflowState.findFirstOrThrow({ where: { tenantId: A, teamId, category: 'BACKLOG', archivedAt: null } });
            const n = TIMELINE_ITEM_LIMIT + 1;
            await prisma.workItem.createMany({
                data: Array.from({ length: n }, (_, i) => ({
                    tenantId: A,
                    projectId: big,
                    teamId,
                    typeId,
                    stateId: state.id,
                    stateCategory: 'BACKLOG' as const,
                    number: 100_000 + i,
                    title: i === 0 ? 'needle' : `bulk ${i}`,
                    sortKey: `a${String(i).padStart(6, '0')}`,
                    createdByUserId: users.owner!,
                })),
            });
            await expect(getWorkItemTimeline(as('ana'), { projectId: big })).rejects.toMatchObject({
                status: 422,
                code: 'TIMELINE_TOO_LARGE',
                details: { reason: 'TIMELINE_TOO_LARGE', count: n, limit: TIMELINE_ITEM_LIMIT, what: 'items' },
            });
            // One fewer is read whole.
            await prisma.workItem.updateMany({ where: { tenantId: A, projectId: big, title: 'bulk 1' }, data: { deletedAt: new Date() } });
            expect((await getWorkItemTimeline(as('ana'), { projectId: big })).rows).toHaveLength(TIMELINE_ITEM_LIMIT);
            expect((await getWorkItemTimeline(as('ana'), { projectId: big, q: 'needle' })).rows.map((r) => r.title)).toEqual(['needle']);
            await prisma.workItem.deleteMany({ where: { tenantId: A, projectId: big } });
        });

        it("the route answers the compact form of the usecase's own read, whatever page the query asks for", async () => {
            mockCtx = as('ana', 'VIEWER', 'READER');
            const res = await read(`timeline?projectId=${projectId}&limit=1&order=due&dir=desc`, import('@/app/api/t/[tenantSlug]/pm/work-items/timeline/route'));
            expect(res.status).toBe(200);
            const wire = (await res.json()) as TimelineWire;
            const usecase = await getWorkItemTimeline(as('ana'), { projectId });
            expect(wire).toEqual(JSON.parse(JSON.stringify(encodeTimeline(usecase))));
            expect(decodeTimeline(wire)).toStrictEqual(JSON.parse(JSON.stringify(usecase)));
            mockCtx = as('boris', 'GUEST');
            expect((await read(`timeline?projectId=${projectId}`, import('@/app/api/t/[tenantSlug]/pm/work-items/timeline/route'))).status).toBe(403);
        });
    });

    describe('a change of dates with the items it pushes later', () => {
        const item = (title: string, startDate: string | null, dueDate: string | null, extra: Record<string, unknown> = {}) =>
            createWorkItem(owner(), { projectId, typeId, title, startDate, dueDate, ...extra });
        const blocks = (from: string, to: string) => addWorkItemRelation(owner(), from, { type: 'BLOCKS', toId: to });
        const dates = (it: { id: string; version: number }, startDate: string | null, dueDate: string | null): RescheduleDates => ({ id: it.id, version: it.version, startDate, dueDate });
        const rows = async (of: string[]) =>
            Object.fromEntries(
                (await prisma.workItem.findMany({ where: { id: { in: of } }, select: { id: true, version: true, sortKey: true, startDate: true, dueDate: true } })).map((r) => [
                    r.id,
                    { version: r.version, sortKey: r.sortKey, startDate: r.startDate?.toISOString().slice(0, 10) ?? null, dueDate: r.dueDate?.toISOString().slice(0, 10) ?? null },
                ]),
            );
        /** a blocks b blocks c; 1 March 2049 is a Monday. */
        async function chain(label: string) {
            const a = await item(`${label} a`, '2049-03-01', '2049-03-02');
            const b = await item(`${label} b`, '2049-03-03', '2049-03-04');
            const c = await item(`${label} c`, null, '2049-03-05');
            await blocks(a.id, b.id);
            await blocks(b.id, c.id);
            return { a, b, c };
        }

        it('what the browser plans over the read, the server takes: the chain moves together and no blocker conflict is left', async () => {
            const { a, b, c } = await chain('plan');
            const cached = scheduleTimeline(decodeTimeline(encodeTimeline(await getWorkItemTimeline(as('ana'), { projectId, q: 'plan' }))));
            const plan = planDateChange(cached, { id: a.id, startDate: '2049-03-08', dueDate: '2049-03-09' }, { hiddenDates: () => ({ startDate: false, dueDate: false }) });
            if (!plan.ok) throw new Error(plan.error);
            expect(Object.fromEntries(plan.push.items.map((i) => [i.id, i.to]))).toEqual({
                [b.id]: { startDate: '2049-03-10', dueDate: '2049-03-11' },
                [c.id]: { startDate: null, dueDate: '2049-03-12' },
            });
            await rescheduleWorkItems(as('ana'), { dragged: dates(a, '2049-03-08', '2049-03-09'), pushed: plan.push.items.map((i) => ({ id: i.id, version: i.version, ...i.to })) });
            const after = await getWorkItemTimeline(as('ana'), { projectId, q: 'plan' });
            const placed = new Map(plan.push.withPushes.rows.map((r) => [r.id, [r.startDate, r.dueDate]]));
            expect(after.rows.map((r) => [r.id, [r.startDate, r.dueDate]])).toEqual([...placed].filter(([id]) => after.rows.some((r) => r.id === id)));
            const schedule = computeTimelineSchedule(after);
            expect(schedule.ok && schedule.items.flatMap((i) => i.conflicts)).not.toContain('STARTS_BEFORE_BLOCKER_FINISHES');
        });

        it('writes each item once: its version, its audit entry with old and new dates, its watcher’s bell, and one summary', async () => {
            const { a, b, c } = await chain('happy');
            for (const it of [a, b, c]) await addWatcher(owner(), it.id, users.boris!);
            await prisma.notification.deleteMany({ where: { tenantId: A } });
            const before = await rows([a.id, b.id, c.id]);
            const result = await rescheduleWorkItems(as('ana'), { dragged: dates(a, '2049-03-08', '2049-03-09'), pushed: [dates(b, '2049-03-10', '2049-03-11'), dates(c, null, '2049-03-12')] });
            const after = await rows([a.id, b.id, c.id]);
            expect(after[a.id]).toEqual({ version: a.version + 1, startDate: '2049-03-08', dueDate: '2049-03-09', sortKey: before[a.id]!.sortKey });
            expect(after[b.id]).toEqual({ version: b.version + 1, startDate: '2049-03-10', dueDate: '2049-03-11', sortKey: before[b.id]!.sortKey });
            expect(after[c.id]).toEqual({ version: c.version + 1, startDate: null, dueDate: '2049-03-12', sortKey: before[c.id]!.sortKey });
            expect(result.items).toEqual([a, b, c].map((it) => ({ id: it.id, version: after[it.id]!.version, startDate: after[it.id]!.startDate, dueDate: after[it.id]!.dueDate })));

            const entries = await prisma.auditLog.findMany({ where: { tenantId: A, action: { in: ['WORK_ITEM_UPDATED', 'WORK_ITEMS_RESCHEDULED'] }, entityId: { in: [a.id, b.id, c.id] } } });
            const meta = (id: string) => entries.filter((e) => e.action === 'WORK_ITEM_UPDATED' && e.entityId === id).map((e) => e.metadataJson as Record<string, unknown>);
            expect([a, b, c].map((it) => meta(it.id).length)).toEqual([1, 1, 1]);
            expect(meta(a.id)[0]).toMatchObject({ rescheduleId: result.rescheduleId, startDate: { from: '2049-03-01', to: '2049-03-08' }, dueDate: { from: '2049-03-02', to: '2049-03-09' } });
            expect(meta(a.id)[0]!.pushedBy).toBeUndefined();
            expect(meta(b.id)[0]).toMatchObject({ rescheduleId: result.rescheduleId, pushedBy: a.id, changedFields: ['startDate', 'dueDate'] });
            expect(meta(c.id)[0]).toMatchObject({ pushedBy: a.id, changedFields: ['dueDate'], startDate: { from: null, to: null } });
            const summary = entries.filter((e) => e.action === 'WORK_ITEMS_RESCHEDULED');
            expect(summary.map((e) => [e.entityId, e.metadataJson])).toEqual([[a.id, expect.objectContaining({ rescheduleId: result.rescheduleId, pushedIds: [b.id, c.id], pushedCount: 2 })]]);

            const bells = await prisma.notification.findMany({ where: { tenantId: A }, select: { userId: true, type: true, message: true } });
            expect(bells.map((n) => n.userId)).toEqual([users.boris, users.boris, users.boris]);
            expect(bells.every((n) => n.type === 'PM_WORK_ITEM_WATCH_UPDATE')).toBe(true);
            expect(bells.map((n) => n.message).join('\n')).toContain('2049-03-12');
        });

        it('one item without pushes changes alone, through the route', async () => {
            const solo = await item('solo', '2049-04-01', '2049-04-02');
            mockCtx = as('ana');
            const post = (body: unknown) =>
                read('bulk/dates', import('@/app/api/t/[tenantSlug]/pm/work-items/bulk/dates/route'), { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
            const res = await post({ dragged: dates(solo, '2049-04-05', '2049-04-06'), pushed: [] });
            expect(res.status).toBe(200);
            expect((await rows([solo.id]))[solo.id]).toMatchObject({ version: solo.version + 1, startDate: '2049-04-05', dueDate: '2049-04-06' });
            // A viewer may look, not move.
            mockCtx = as('boris', 'VIEWER', 'READER');
            expect((await post({ dragged: dates({ id: solo.id, version: solo.version + 1 }, null, null), pushed: [] })).status).toBe(403);
        });

        it('is all or nothing: a stale version anywhere refuses the whole change and names it', async () => {
            const { a, b, c } = await chain('stale');
            const before = await rows([a.id, b.id, c.id]);
            await expect(
                rescheduleWorkItems(as('ana'), { dragged: dates(a, '2049-03-08', '2049-03-09'), pushed: [dates(b, '2049-03-10', '2049-03-11'), { ...dates(c, null, '2049-03-12'), version: c.version + 5 }] }),
            ).rejects.toMatchObject({ status: 409, details: { reason: 'VERSION_CONFLICT', workItemIds: [c.id], versions: { [c.id]: c.version } } });
            expect(await rows([a.id, b.id, c.id])).toEqual(before);
        });

        it('refuses an item that is not downstream, also through a deleted item, and one it cannot see', async () => {
            const { a } = await chain('reach');
            const elsewhere = await item('reach elsewhere', '2049-03-03', '2049-03-04');
            const send = (dragged: RescheduleDates, pushed: RescheduleDates[], ctx = as('ana')) => reason(rescheduleWorkItems(ctx, { dragged, pushed }));
            expect(await send(dates(a, '2049-03-08', '2049-03-09'), [dates(elsewhere, '2049-03-10', '2049-03-11')])).toBe('400 NOT_DOWNSTREAM');
            const x = await item('relay x', '2049-03-01', '2049-03-02');
            const y = await item('relay y', '2049-03-03', '2049-03-03');
            const z = await item('relay z', '2049-03-04', '2049-03-04');
            await blocks(x.id, y.id);
            await blocks(y.id, z.id);
            await deleteWorkItem(owner(), y.id);
            expect(await send(dates(x, '2049-03-08', '2049-03-09'), [dates(z, '2049-03-10', '2049-03-10')])).toBe('400 NOT_DOWNSTREAM');
            expect(await send(dates(y, '2049-03-08', '2049-03-09'), [])).toMatch(/^404/);
            expect(await send(dates(a, '2049-03-08', '2049-03-09'), [], as('ownerB', 'OWNER', 'OWNER', B))).toMatch(/^404/);
            expect(await send(dates(a, '2049-03-08', '2049-03-09'), [], as('boris', 'VIEWER', 'READER'))).toMatch(/^403/);
        });

        it('refuses a pushed item moved earlier, not moved, or given or cleared a date', async () => {
            const { a, b, c } = await chain('later');
            const send = (pushed: RescheduleDates[]) => reason(rescheduleWorkItems(as('ana'), { dragged: dates(a, '2049-03-08', '2049-03-09'), pushed }));
            expect(await send([dates(b, '2049-03-02', '2049-03-11')])).toBe('400 PUSH_NOT_LATER');
            expect(await send([dates(b, '2049-03-03', '2049-03-04')])).toBe('400 PUSH_NOT_LATER');
            expect(await send([dates(c, '2049-03-06', '2049-03-07')])).toBe('400 PUSH_NOT_LATER');
            expect(await send([dates(b, null, '2049-03-11')])).toBe('400 PUSH_NOT_LATER');
        });

        it('refuses a closed item, an archived project, a hidden or required date, and a start after the due date', async () => {
            const send = (dragged: RescheduleDates, pushed: RescheduleDates[] = []) => reason(rescheduleWorkItems(as('ana'), { dragged, pushed }));
            const { a, b } = await chain('rules');
            const done = await setWorkItemState(owner(), b.id, { stateId: await stateOf('DONE') });
            expect(await send(dates(a, '2049-03-08', '2049-03-09'), [dates(done, '2049-03-10', '2049-03-11')])).toBe('409 ITEM_CLOSED');
            expect(await send(dates(a, '2049-03-09', '2049-03-08'))).toBe('400 START_AFTER_DUE');

            const strict = await createWorkItemType(owner(), { name: `Strict ${SUITE}` });
            await setTypeField(owner(), strict.id, { field: 'startDate', requirement: 'HIDDEN' });
            await setTypeField(owner(), strict.id, { field: 'dueDate', requirement: 'REQUIRED' });
            const hidden = await createWorkItem(owner(), { projectId, typeId: strict.id, title: 'hides its start', dueDate: '2049-03-02' });
            expect(await send(dates(hidden, '2049-03-01', '2049-03-02'))).toBe('400 FIELD_HIDDEN');
            expect(await send(dates(hidden, null, null))).toBe('400 FIELD_SET_UNMET');

            const archived = await createProject(owner(), { teamId, name: 'Old', keyPrefix: 'TLO' });
            const old = await createWorkItem(owner(), { projectId: archived.id, typeId, title: 'in an archived project', startDate: '2049-03-01', dueDate: '2049-03-02' });
            await setProjectArchived(owner(), archived.id, true);
            expect(await send(dates(old, '2049-03-08', '2049-03-09'))).toBe('409 PROJECT_ARCHIVED');
        });

        it('two changes over overlapping chains at once: no deadlock, one applies, the other is refused for its versions', async () => {
            for (let round = 0; round < 3; round += 1) {
                const { a, b, c } = await chain(`race ${round}`);
                const settled = await Promise.allSettled([
                    rescheduleWorkItems(as('ana'), { dragged: dates(a, '2049-03-08', '2049-03-09'), pushed: [dates(b, '2049-03-10', '2049-03-11'), dates(c, null, '2049-03-12')] }),
                    rescheduleWorkItems(as('boris'), { dragged: dates(b, '2049-03-15', '2049-03-16'), pushed: [dates(c, null, '2049-03-17')] }),
                ]);
                const failures = settled.flatMap((r) => (r.status === 'rejected' ? [r.reason as unknown] : []));
                expect(failures).toEqual([expect.objectContaining({ status: 409, details: expect.objectContaining({ reason: 'VERSION_CONFLICT' }) })]);
                const after = await rows([a.id, b.id, c.id]);
                const first = settled[0]!.status === 'fulfilled';
                expect([after[a.id]!.version - a.version, after[b.id]!.version - b.version, after[c.id]!.version - c.version]).toEqual([first ? 1 : 0, 1, 1]);
                expect(after[c.id]!.dueDate).toBe(first ? '2049-03-12' : '2049-03-17');
            }
        });

        it('the audit chain verifies', async () => {
            expect((await verifyAuditChain(A, prisma)).valid).toBe(true);
        });
    });
});
