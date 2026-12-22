/**
 * Allocation and the Workload read in the PM module (Islestone module A21b),
 * against a real database, as `app_user`:
 *
 *   - what counts: live, open items of hours teams with an estimate, each on its
 *     assignee, its remaining minutes (less the time recorded on it, for a holder
 *     of `pm_time.view` only) spread over its working days; done items, points
 *     work and unestimated work never placed, the latter two named beside the
 *     hours; undated work named;
 *   - overdue work on today's next working day; a later window leaving it out;
 *   - over capacity; a deactivated member who still holds work shown with no
 *     capacity; work assigned to nobody as its own row;
 *   - an archived project's work left out, and another workspace's never read;
 *   - the filters narrowing the people (named, a recipient list, a project or
 *     team with its share, over capacity only);
 *   - the cell: its items most minutes first, why each is there, listed only for
 *     a reader of work items; the unassigned cell; the range refused; a guest
 *     refused;
 *   - never a time-off type in either answer;
 *   - the page (A21c): what it hands each role, and a 404 for a guest.
 *
 * Islestone's `tests/integration/workload-allocation.test.ts` (3.5b; its owner
 * decisions 292 to 298), same licensor, on the module's tables, keys and contexts.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';
import type { RequestContext } from '@/app-layer/types';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { createRecipientList } from '@/app-layer/usecases/pm/recipient-list';
import { createTeam, updateTeam } from '@/app-layer/usecases/pm/team';
import { addTimeEntry } from '@/app-layer/usecases/pm/time-entry';
import { setTimeOffDays } from '@/app-layer/usecases/pm/time-off';
import { createWorkItem, setWorkItemState } from '@/app-layer/usecases/pm/work-item';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { getWorkload, getWorkloadCell } from '@/app-layer/usecases/pm/workload';
import { getPermissionsForRole, withModuleRoles, type PermissionSet } from '@/lib/permissions';
import { workloadPageContext } from '@/lib/pm/server/workload-pages.server';
import { hashForLookup } from '@/lib/security/encryption';

// The page reader resolves its context from the session; here a test names it.
let mockCtx: unknown;
jest.mock('@/app-layer/context', () => ({ ...jest.requireActual('@/app-layer/context'), getTenantCtx: async () => mockCtx }));
jest.mock('next/navigation', () => ({
    ...jest.requireActual('next/navigation'),
    notFound: () => {
        throw new Error('NEXT_NOT_FOUND');
    },
}));

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const T = `pm-wka-${SUITE}`;
const OTHER = `pm-wka-b-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
/** Each PM role with the inflect role its member holds here. */
const INFLECT_ROLE = { OWNER: 'OWNER', MEMBER: 'EDITOR', VIEWER: 'READER', GUEST: 'READER' } as const satisfies Record<string, Role>;
type PmRole = keyof typeof INFLECT_ROLE;

/** A member's context, each a request of its own; `tweak` changes the module's permissions (a custom role's). */
function ctxOf(who: string, role: PmRole, extra: Partial<RequestContext> = {}, tweak?: (p: PermissionSet) => void): RequestContext {
    const moduleRoles = { PM: role };
    const appPermissions = structuredClone(withModuleRoles(getPermissionsForRole(INFLECT_ROLE[role]), moduleRoles as never));
    tweak?.(appPermissions);
    return makeRequestContext(INFLECT_ROLE[role], { tenantId: T, tenantSlug: T, userId: users[who], requestId: `${SUITE}-${randomUUID()}`, heldModules: ['PM'], moduleRoles, appPermissions, ...extra });
}

async function reasonOf(p: Promise<unknown>): Promise<string> {
    try {
        await p;
    } catch (err) {
        const e = err as { details?: { reason?: string }; status?: number; message?: string };
        return e.details?.reason ?? `${e.status ?? ''} ${e.message ?? ''}`;
    }
    return 'no error';
}

/** This week's Monday in UTC (the tests' workspace counts on the default calendar in UTC), plus `n` days. */
function fromThisMonday(n: number): string {
    const now = new Date();
    const back = (now.getUTCDay() + 6) % 7;
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - back + n)).toISOString().slice(0, 10);
}
const NEXT = (n: number) => fromThisMonday(7 + n);

describeFn('allocation and the Workload read', () => {
    let owner: RequestContext;
    let ana: RequestContext;
    let viewer: RequestContext;
    let outsider: RequestContext;
    const ids: Record<string, string> = {};
    let webId = '';
    let opsId = '';
    let hoursTeamId = '';

    async function mk(who: string, role: PmRole, tenantId = T): Promise<RequestContext> {
        const email = `pm-wka-${who}-${SUITE}@example.com`;
        users[who] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: who } })).id;
        await prisma.tenantMembership.create({ data: { tenantId, userId: users[who]!, role: INFLECT_ROLE[role] } });
        await prisma.tenantModuleRole.create({ data: { tenantId, userId: users[who]!, module: 'PM', role } });
        return ctxOf(who, role, { tenantId, tenantSlug: tenantId });
    }

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${T},${OTHER}`;
        orgId = (await prisma.organization.create({ data: { name: T, slug: T } })).id;
        for (const t of [T, OTHER]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        owner = await mk('owner', 'OWNER');
        ana = await mk('ana', 'MEMBER');
        await mk('bo', 'MEMBER');
        viewer = await mk('viewer', 'VIEWER');
        outsider = await mk('outsider', 'OWNER', OTHER);

        const hours = await createTeam(owner, { name: 'Hours' });
        hoursTeamId = hours.id;
        await updateTeam(owner, hours.id, { estimateUnit: 'HOURS' });
        const points = await createTeam(owner, { name: 'Points' });
        await updateTeam(owner, points.id, { estimateUnit: 'POINTS' });
        const none = await createTeam(owner, { name: 'None' });
        webId = (await createProject(owner, { teamId: hours.id, name: 'Website', keyPrefix: 'WEB' })).id;
        opsId = (await createProject(owner, { teamId: hours.id, name: 'Ops', keyPrefix: 'OPS' })).id;
        const ptsId = (await createProject(owner, { teamId: points.id, name: 'Pointed', keyPrefix: 'PTS' })).id;
        const noneId = (await createProject(owner, { teamId: none.id, name: 'Loose', keyPrefix: 'LSE' })).id;
        const typeId = (await listWorkItemTypes(owner))[0]!.id;

        const make = async (name: string, input: Record<string, unknown>) => {
            ids[name] = (await createWorkItem(owner, { projectId: webId, typeId, title: name, ...input })).id;
        };
        await make('a1', { assigneeId: users.ana, startDate: NEXT(0), dueDate: NEXT(4), estimateMinutes: 600 });
        await make('a2', { projectId: opsId, assigneeId: users.ana, dueDate: NEXT(9), estimateMinutes: 300 });
        await make('a3', { assigneeId: users.ana, estimateMinutes: 90 });
        await make('a4', { assigneeId: users.ana });
        await make('a5', { projectId: ptsId, assigneeId: users.ana, estimatePoints: 5 });
        await make('a6', { projectId: noneId, assigneeId: users.ana });
        await make('a7', { assigneeId: users.ana, dueDate: fromThisMonday(-10), estimateMinutes: 120 });
        await make('a8', { assigneeId: users.ana, startDate: NEXT(0), dueDate: NEXT(4), estimateMinutes: 9000 });
        await make('a9', { assigneeId: users.ana, startDate: NEXT(0), dueDate: NEXT(4), estimateMinutes: 2000 });
        await make('u1', { dueDate: NEXT(1), estimateMinutes: 200 });
        await make('b1', { assigneeId: users.bo, dueDate: NEXT(2), estimateMinutes: 60 });
        // a8 is done: never counted.
        const done = hours.workflowStates.find((s) => s.category === 'DONE')!.id;
        await setWorkItemState(owner, ids.a8!, { stateId: done });
        // Recorded time shrinks a1's remaining minutes (to holders of time.view).
        await addTimeEntry(ana, { workItemId: ids.a1!, workDate: fromThisMonday(-1), minutes: 100 });
        // Time off in next week (dates and hours only, never the type).
        await setTimeOffDays(ana, { days: [{ day: NEXT(3), minutes: null, type: 'SICK' }] });
        // Bo leaves, still holding b1.
        await prisma.tenantMembership.updateMany({ where: { tenantId: T, userId: users.bo }, data: { status: 'DEACTIVATED' } });
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [T, OTHER]);
        await prisma.tenant.updateMany({ where: { id: { in: [T, OTHER] } }, data: { deletedAt: new Date() } });
        await prisma.tenantModuleRole.deleteMany({ where: { tenantId: { in: [T, OTHER] } } });
        await prisma.notification.deleteMany({ where: { tenantId: { in: [T, OTHER] } } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: { in: [T, OTHER] } } });
        await prisma.workItem.updateMany({ where: { tenantId: { in: [T, OTHER] } }, data: { assigneeId: null } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: [T, OTHER] } } });
        await prisma.tenant.deleteMany({ where: { id: { in: [T, OTHER] } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    const row = (data: Awaited<ReturnType<typeof getWorkload>>, who: string) => data.people.find((p) => p.userId === users[who]);

    it('places counted work on each assignee, names what it cannot place, and flags over capacity', async () => {
        const data = await getWorkload(viewer, { weeks: 3 });
        const a = row(data, 'ana')!;
        // a1 (600 − 100 recorded) and a9 in next week; a7 overdue on today's next working day (this week, or next
        // on a weekend); a2 on one day the week after.
        expect(a.allocated[0]! + a.allocated[1]!).toBe(500 + 2000 + 120);
        expect(a.allocated[2]).toBe(300);
        expect(a.noDates).toEqual({ count: 1, minutes: 90 });
        expect(a.notEstimated).toBe(2);
        expect(a.pointsWork).toEqual({ count: 1, points: 5 });
        expect(a.later).toBe(0);
        // Next week: 40 hours less a whole day of time off, so 2,500 or more allocated is over.
        expect(a.capacity[1]).toBe(1920);
        expect(a.over[1]).toBe(a.allocated[1]! - 1920);
        expect(data.timeSpentCounted).toBe(true);

        const b = row(data, 'bo')!;
        expect(b.active).toBe(false);
        expect(b.capacity).toEqual([0, 0, 0]);
        expect(b.over[1]).toBe(60);

        expect(data.unassigned?.allocated).toEqual([0, 200, 0]);
        expect(row(data, 'viewer')!.allocated).toEqual([0, 0, 0]);
        expect(JSON.stringify(data)).not.toContain('"type"');
        expect(JSON.stringify(data)).not.toContain('SICK');
    });

    it('counts the whole estimate for a caller who may not see an item\'s time (decision 295)', async () => {
        const noTime = ctxOf('viewer', 'VIEWER', {}, (p) => (p.pm_time.view = false));
        const data = await getWorkload(noTime, { weeks: 3 });
        expect(data.timeSpentCounted).toBe(false);
        expect(row(data, 'ana')!.allocated[0]! + row(data, 'ana')!.allocated[1]!).toBe(600 + 2000 + 120);
    });

    it('leaves overdue work out of a window that starts after the current week', async () => {
        const data = await getWorkload(viewer, { from: NEXT(0), weeks: 2 });
        expect(row(data, 'ana')!.allocated).toEqual([2500, 300]);
        expect(await reasonOf(getWorkload(viewer, { from: fromThisMonday(-7) }))).toBe('WORKLOAD_RANGE');
        expect(await reasonOf(getWorkload(viewer, { from: NEXT(1) }))).toBe('WORKLOAD_RANGE');
        expect(await reasonOf(getWorkload(viewer, { weeks: 27 }))).toBe('WORKLOAD_RANGE');
    });

    it('narrows the people, never their figures', async () => {
        const mine = await getWorkload(ana, { userId: 'me', weeks: 3 });
        expect(mine.people.map((p) => p.userId)).toEqual([users.ana]);
        expect(mine.unassigned).toBeNull();
        expect(mine.people[0]!.allocated[2]).toBe(300);

        const ops = await getWorkload(viewer, { projectId: opsId, weeks: 3 });
        expect(ops.people.map((p) => p.userId)).toEqual([users.ana]);
        expect(ops.people[0]!.share).toEqual([0, 0, 300]);
        expect(ops.people[0]!.allocated[2]).toBe(300);
        expect(ops.unassigned).toBeNull();

        const team = await getWorkload(viewer, { teamId: hoursTeamId, weeks: 3 });
        expect(team.people.map((p) => p.userId).sort()).toEqual([users.ana, users.bo].sort());
        expect(team.unassigned?.share).toEqual([0, 200, 0]);

        const over = await getWorkload(viewer, { over: 'true', weeks: 3 });
        expect(over.people.map((p) => p.userId).sort()).toEqual([users.ana, users.bo].sort());
        expect(over.unassigned).toBeNull();

        const list = await createRecipientList(owner, null, { name: 'Planners', userIds: [users.ana!] });
        const listed = await getWorkload(viewer, { recipientListId: list.id, weeks: 3 });
        expect(listed.people.map((p) => p.userId)).toEqual([users.ana]);
        expect(listed.filters.recipientListId).toBe(list.id);
    });

    it('lists the items filling a week, most minutes first, with why each is there', async () => {
        const cell = await getWorkloadCell(viewer, { userId: users.ana!, week: NEXT(0) });
        expect(cell.itemsShown).toBe(true);
        const keyed = cell.items.filter((i) => i.id !== ids.a7);
        expect(keyed.map((i) => i.title)).toEqual(['a9', 'a1']);
        expect(keyed[0]).toMatchObject({ minutes: 2000, reason: 'SPREAD', workingDays: 5, from: NEXT(0), to: NEXT(4), projectName: 'Website' });
        expect(keyed[0]!.key).toMatch(/^WEB-\d+$/);
        expect(keyed[1]).toMatchObject({ minutes: 500, estimateMinutes: 600, remainingMinutes: 500 });
        expect(cell.capacityMinutes).toBe(1920);
        expect(cell.timeOff).toEqual([{ day: NEXT(3), minutes: null }]);
        expect(cell.overMinutes).toBe(cell.allocatedMinutes - 1920);
        expect(JSON.stringify(cell)).not.toContain('"type"');

        const later = await getWorkloadCell(viewer, { userId: users.ana!, week: NEXT(7) });
        expect(later.items.map((i) => i.title)).toEqual(['a2']);
        expect(later.items[0]).toMatchObject({ reason: 'ONE_DAY', minutes: 300 });

        const nobody = await getWorkloadCell(viewer, { userId: 'unassigned', week: NEXT(0) });
        expect(nobody.items.map((i) => i.title)).toEqual(['u1']);
        expect(nobody.capacityMinutes).toBeNull();

        const deactivated = await getWorkloadCell(viewer, { userId: users.bo!, week: NEXT(0) });
        expect(deactivated).toMatchObject({ active: false, capacityMinutes: 0, overMinutes: 60 });
    });

    it('withholds the items from a caller who may not read work items, and refuses a week outside the range', async () => {
        const noItems = ctxOf('viewer', 'VIEWER', {}, (p) => (p.pm_work_items.view = false));
        const cell = await getWorkloadCell(noItems, { userId: users.ana!, week: NEXT(0) });
        expect(cell.itemsShown).toBe(false);
        expect(cell.items).toEqual([]);
        expect(cell.allocatedMinutes).toBeGreaterThan(0);
        expect(await reasonOf(getWorkloadCell(viewer, { userId: users.ana!, week: fromThisMonday(-7) }))).toBe('WORKLOAD_RANGE');
        expect(await reasonOf(getWorkloadCell(viewer, { userId: 'nobody', week: NEXT(0) }))).toMatch(/404/);
    });

    it('leaves out an archived project\'s work, another workspace\'s people and a guest', async () => {
        const oldId = (await createProject(owner, { teamId: hoursTeamId, name: 'Old', keyPrefix: 'OLD' })).id;
        const typeId = (await listWorkItemTypes(owner))[0]!.id;
        await createWorkItem(owner, { projectId: oldId, typeId, title: 'old', assigneeId: users.owner, dueDate: NEXT(2), estimateMinutes: 45 });
        expect(row(await getWorkload(viewer, { weeks: 3 }), 'owner')!.allocated).toEqual([0, 45, 0]);
        await setProjectArchived(owner, oldId, true);
        expect(row(await getWorkload(viewer, { weeks: 3 }), 'owner')!.allocated).toEqual([0, 0, 0]);

        const theirs = await getWorkload(outsider, { weeks: 3 });
        expect(theirs.people.map((p) => p.userId)).toEqual([users.outsider]);
        expect(theirs.unassigned).toBeNull();
        expect(await reasonOf(getWorkloadCell(outsider, { userId: users.ana!, week: NEXT(0) }))).toMatch(/404/);

        const guest = ctxOf('viewer', 'GUEST');
        expect(await reasonOf(getWorkload(guest, {}))).toBe('PM_WORKLOAD_VIEW_REQUIRED');
        expect(await reasonOf(getWorkloadCell(guest, { userId: users.ana!, week: NEXT(0) }))).toBe('PM_WORKLOAD_VIEW_REQUIRED');
    });

    it('hands the page what each role may do and the filters it may use, and a guest a 404', async () => {
        const page = (ctx: RequestContext) => {
            mockCtx = ctx;
            return workloadPageContext(T);
        };
        const list = await createRecipientList(owner, null, { name: 'On the page' });
        const own = await page(owner);
        expect(own).toMatchObject({ affordances: { view: true, recordOwnTimeOff: true, manage: true }, userId: users.owner });
        // Today is in this week: the first the page shows.
        expect(own.today >= fromThisMonday(0) && own.today <= fromThisMonday(6)).toBe(true);
        expect(own.work?.config.projects.map((p) => p.keyPrefix)).toEqual(expect.arrayContaining(['OPS', 'WEB']));
        expect(own.recipientLists).toContainEqual({ id: list.id, name: 'On the page' });

        const member = await page(ana);
        expect(member.affordances).toEqual({ view: true, recordOwnTimeOff: true, manage: false });
        expect(member.work?.affordances.assign).toBe(true);
        expect((await page(viewer)).affordances).toEqual({ view: true, recordOwnTimeOff: true, manage: false });

        // Without work items: the figures and one's own time off, no item, no project, team or list to narrow by.
        expect(await page(ctxOf('viewer', 'VIEWER', {}, (p) => (p.pm_work_items.view = false)))).toMatchObject({ work: null, recipientLists: [] });
        await expect(page(ctxOf('viewer', 'GUEST'))).rejects.toThrow('NEXT_NOT_FOUND');
    });
});
