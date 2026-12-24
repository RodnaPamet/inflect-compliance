/**
 * The PM module's roadmap (Islestone module A16e; Islestone's
 * `tests/integration/roadmap.test.ts`, sub-phase 3.2c, same licensor; its
 * owner decisions 210, 215 and 217), against a real database:
 *
 *   - a project's bar is the engine's span of its live, non-cancelled items'
 *     stored dates on its team's calendar (a due date alone is one working
 *     day ending on it, a start alone one working day from it); an
 *     initiative's the span of its projects, archived ones included; "No
 *     initiative" holds the unlinked projects and those of a deleted
 *     initiative; nothing dated is no bar;
 *   - due dates are diamonds: a project finishing after its initiative's or
 *     goal's due date is flagged, and so is the initiative; a project is late
 *     when its due date passed with open items, its latest open item is due
 *     after it, or a milestone of it is late;
 *   - grouped by goal, a goal spans its subtree's projects and the items
 *     naming it directly, and counts each item once;
 *   - the filters and their 404s; `pm_projects.view` asked beside
 *     `pm_goals.view`; what the page reads on the server (its 404 for a Guest
 *     is `pm-goals.test.ts`'s);
 *   - nothing is written.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import type { RequestContext } from '@/app-layer/types';
import { addDays, dayKey } from '@/app-layer/domain/pm/cycle';
import { cycleToday } from '@/app-layer/usecases/pm/cycle';
import { createGoal, deleteGoal } from '@/app-layer/usecases/pm/goal';
import { setInitiativeHealth } from '@/app-layer/usecases/pm/goal-health';
import { createInitiative, deleteInitiative } from '@/app-layer/usecases/pm/initiative';
import { createMilestone } from '@/app-layer/usecases/pm/milestone';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { getRoadmap } from '@/app-layer/usecases/pm/roadmap';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, deleteWorkItem, setWorkItemState } from '@/app-layer/usecases/pm/work-item';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { roadmapPageContext } from '@/lib/pm/server/goal-pages.server';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';

let mockCtx: RequestContext;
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
const A = `pm-rdm-${SUITE}`;
const ORG = `pm-rdm-org-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

/** A context of `key` holding `pmRole`'s keys. */
function as(key: string, pmRole: string, inflectRole: Role): RequestContext {
    const moduleRoles = { PM: pmRole };
    return makeRequestContext(inflectRole, {
        tenantId: A,
        tenantSlug: A,
        userId: users[key],
        heldModules: ['PM'],
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
    });
}

async function openWorkspace(members: ReadonlyArray<readonly [key: string, role: Role]>) {
    process.env.MODULE_PREVIEW_PM_TENANTS = A;
    orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
    await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: orgId } });
    await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
    for (const [key, role] of members) {
        const email = `pm-rdm-${key}-${SUITE}@example.com`;
        users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users[key]!, role } });
    }
}

async function closeWorkspace() {
    if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
    else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
    await deleteAuditRowsForTenants(prisma, [A]);
    await prisma.tenant.updateMany({ where: { id: A }, data: { deletedAt: new Date() } });
    await prisma.notification.deleteMany({ where: { tenantId: A } });
    await prisma.workItem.deleteMany({ where: { tenantId: A } });
    await prisma.goal.deleteMany({ where: { tenantId: A } });
    await prisma.initiative.deleteMany({ where: { tenantId: A } });
    await prisma.tenantMembership.deleteMany({ where: { tenantId: A } });
    await prisma.tenant.deleteMany({ where: { id: A } });
    await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
    await prisma.organization.deleteMany({ where: { id: orgId } });
    await deleteAuditRowsForUsers(prisma, Object.values(users));
    await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
    await prisma.$disconnect();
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

describeFn('the PM roadmap', () => {
    let owner: RequestContext;
    let viewer: RequestContext;
    let teamId = '';
    let otherTeamId = '';
    let typeId = '';
    let cancelledStateId = '';
    let today: Date;
    let seq = 0;
    const savedTz = process.env.NOTIFICATIONS_TZ;
    const k = (n: number) => dayKey(addDays(today, n));

    const ids: Record<string, string> = {};

    const project = async (name: string, opts: { initiativeId?: string; dueDate?: string; team?: string } = {}) => {
        seq += 1;
        const p = await createProject(owner, {
            teamId: opts.team ?? teamId,
            name,
            keyPrefix: `RM${seq}`,
            ...(opts.initiativeId ? { initiativeId: opts.initiativeId } : {}),
            ...(opts.dueDate ? { dueDate: opts.dueDate } : {}),
        });
        return p.id;
    };
    const item = async (projectId: string, dates: { startDate?: string; dueDate?: string } = {}, extra: { goalId?: string; milestoneId?: string } = {}) =>
        (await createWorkItem(owner, { projectId, typeId, title: `Item ${++seq}`, ...dates, ...extra })).id;

    beforeAll(async () => {
        process.env.NOTIFICATIONS_TZ = 'UTC';
        await openWorkspace([
            ['owner', 'OWNER'],
            ['viewer', 'READER'],
        ]);
        today = cycleToday();
        owner = as('owner', 'OWNER', 'OWNER');
        viewer = as('viewer', 'VIEWER', 'READER');
        const team = await createTeam(owner, { name: 'Core' });
        teamId = team.id;
        cancelledStateId = team.workflowStates.find((s) => s.category === 'CANCELLED')!.id;
        otherTeamId = (await createTeam(owner, { name: 'Edge' })).id;
        typeId = (await listWorkItemTypes(owner))[0]!.id;

        // G1 (due 2051-05-15) ⊃ G1a; I1 serves G1 (due 2051-04-30), I3 serves G1a.
        ids.g1 = (await createGoal(owner, { title: 'Grow', dueDate: '2051-05-15' })).id;
        ids.g1a = (await createGoal(owner, { title: 'Grow abroad', parentId: ids.g1 })).id;
        ids.i1 = (await createInitiative(owner, { name: 'Launch', goalId: ids.g1, dueDate: '2051-04-30' })).id;
        ids.i3 = (await createInitiative(owner, { name: 'Expand', goalId: ids.g1a })).id;

        // P1: both dates, a Sunday due date alone, a Saturday start alone, no dates, a cancelled and a deleted item.
        ids.p1 = await project('Alpha', { initiativeId: ids.i1 });
        await item(ids.p1, { startDate: '2051-03-06', dueDate: '2051-03-10' });
        await item(ids.p1, { dueDate: '2051-03-05' });
        await item(ids.p1, { startDate: '2051-04-15' });
        ids.p1Undated = await item(ids.p1);
        const cancelled = await item(ids.p1, { dueDate: '2051-12-29' });
        await setWorkItemState(owner, cancelled, { stateId: cancelledStateId });
        const deleted = await item(ids.p1, { startDate: '2050-01-03' });
        await deleteWorkItem(owner, deleted);
        // P2 finishes after I1's and G1's due dates.
        ids.p2 = await project('Beta', { initiativeId: ids.i1 });
        await item(ids.p2, { startDate: '2051-05-02', dueDate: '2051-05-31' });
        // P5, archived, starts I1's bar earlier.
        ids.p5 = await project('Epsilon', { initiativeId: ids.i1 });
        await item(ids.p5, { startDate: '2051-02-01', dueDate: '2051-02-15' });
        await setProjectArchived(owner, ids.p5, true);
        // P6 under I3 (G1a).
        ids.p6 = await project('Zeta', { initiativeId: ids.i3 });
        await item(ids.p6, { dueDate: '2051-09-01' });
        // Unlinked: P3 dated, P4 nothing; an item of P3 and one of P1 name G1 directly.
        ids.p3 = await project('Gamma');
        await item(ids.p3, { dueDate: '2051-02-15' });
        ids.direct = await item(ids.p3, { dueDate: '2051-08-01' }, { goalId: ids.g1 });
        await item(ids.p1, { dueDate: '2051-03-10' }, { goalId: ids.g1 });
        ids.p4 = await project('Delta');
    });

    afterAll(async () => {
        if (savedTz === undefined) delete process.env.NOTIFICATIONS_TZ;
        else process.env.NOTIFICATIONS_TZ = savedTz;
        await closeWorkspace();
    });

    it('draws a project as the span of its items\' planned days, and an initiative as the span of its projects (decision 215)', async () => {
        const r = await getRoadmap(viewer);
        const p = new Map(r.projects.map((x) => [x.id, x]));
        // Fri 03-03 (the Sunday due date's working day) to Mon 04-17 (the Saturday start's): cancelled and deleted items ignored.
        expect(p.get(ids.p1)!.span).toEqual({ start: '2051-03-03', end: '2051-04-17' });
        expect(p.get(ids.p2)!.span).toEqual({ start: '2051-05-02', end: '2051-05-31' });
        // The archived project is not shown, but its dates and items count for its initiative.
        expect(p.has(ids.p5)).toBe(false);
        const i1 = r.initiatives.find((i) => i.id === ids.i1)!;
        expect(i1.span).toEqual({ start: '2051-02-01', end: '2051-05-31' });
        expect(i1.progress.scope).toBe(p.get(ids.p1)!.progress.scope + p.get(ids.p2)!.progress.scope + 1);
        // "No initiative": P3 and P4; P4 has no dated item.
        expect(r.unlinked.shown).toBe(true);
        expect(r.unlinked.span).toEqual({ start: '2051-02-15', end: '2051-08-01' });
        expect(p.get(ids.p4)!.span).toBeNull();
        expect(p.get(ids.p4)!.initiativeId).toBeNull();
        // Grouped by initiative, goals carry their names only.
        expect(r.groupBy).toBe('initiative');
        expect(r.goals.find((g) => g.id === ids.g1)).toMatchObject({ title: 'Grow', span: null });
    });

    it('flags a project finishing after its initiative\'s or goal\'s due date, and the initiative (decision 210)', async () => {
        const r = await getRoadmap(owner);
        const p = new Map(r.projects.map((x) => [x.id, x]));
        expect(p.get(ids.p1)).toMatchObject({ finishesAfterInitiativeDue: false, finishesAfterGoalDue: false });
        expect(p.get(ids.p2)).toMatchObject({ finishesAfterInitiativeDue: true, finishesAfterGoalDue: true });
        expect(r.initiatives.find((i) => i.id === ids.i1)!.finishesAfterDue).toBe(true);
        expect(r.initiatives.find((i) => i.id === ids.i3)!.finishesAfterDue).toBe(false);
    });

    it('shows archived projects when asked', async () => {
        const r = await getRoadmap(owner, { archived: 'true' });
        expect(r.projects.find((p) => p.id === ids.p5)).toMatchObject({ archived: true, span: { start: '2051-02-01', end: '2051-02-15' } });
    });

    it('a project is late by its due date, its latest open item or a late milestone; undated milestones are not read', async () => {
        const ini = (await createInitiative(owner, { name: 'Late things' })).id;
        const overdue = await project('Late one', { initiativeId: ini, dueDate: k(-3) });
        await item(overdue, { dueDate: k(-5) });
        const itemAfter = await project('Late two', { initiativeId: ini, dueDate: k(10) });
        await item(itemAfter, { dueDate: k(20) });
        const withMilestone = await project('Late three', { initiativeId: ini });
        const m = await createMilestone(owner, withMilestone, { name: 'Passed', dueDate: k(-2) });
        await createMilestone(owner, withMilestone, { name: 'Undated' });
        await item(withMilestone, {}, { milestoneId: m.id });
        const r = await getRoadmap(owner, { initiativeId: ini });
        const p = new Map(r.projects.map((x) => [x.id, x]));
        expect(p.get(overdue)).toMatchObject({ overdue: true, itemDueAfter: false, lateMilestones: 0, late: true });
        expect(p.get(itemAfter)).toMatchObject({ overdue: false, itemDueAfter: true, late: true });
        expect(p.get(withMilestone)).toMatchObject({ lateMilestones: 1, late: true, span: null });
        expect(r.milestones.map((x) => x.name)).toEqual(['Passed']);
        expect(r.milestones[0]).toMatchObject({ late: true, dueDate: k(-2) });
        expect(r.unlinked.shown).toBe(false);
        expect(r.initiatives.map((i) => i.id)).toEqual([ini]);
    });

    it('grouped by goal: a goal spans its subtree and its direct items, each item counted once', async () => {
        const r = await getRoadmap(owner, { groupBy: 'goal' });
        const g1 = r.goals.find((g) => g.id === ids.g1)!;
        const g1a = r.goals.find((g) => g.id === ids.g1a)!;
        // I1's projects (P5 archived included), I3's P6 under G1a, and the direct item of P3.
        expect(g1.span).toEqual({ start: '2051-02-01', end: '2051-09-01' });
        expect(g1a.span).toEqual({ start: '2051-09-01', end: '2051-09-01' });
        const i1 = r.initiatives.find((i) => i.id === ids.i1)!;
        const i3 = r.initiatives.find((i) => i.id === ids.i3)!;
        // The direct item of P1 is already on the project path; the one of P3 is added once.
        expect(g1.progress.scope).toBe(i1.progress.scope + i3.progress.scope + 1);
        expect(g1.finishesAfterDue).toBe(true);
    });

    it('filters by goal (its subtree), initiative, team and health; a deleted target is 404', async () => {
        const byGoal = await getRoadmap(owner, { goalId: ids.g1a });
        expect(byGoal.initiatives.map((i) => i.id)).toEqual([ids.i3]);
        expect(byGoal.projects.map((p) => p.id)).toEqual([ids.p6]);
        expect(byGoal.unlinked.shown).toBe(false);

        const edge = (await createInitiative(owner, { name: 'Edge work' })).id;
        const edgeProject = await project('Edge project', { initiativeId: edge, team: otherTeamId });
        await item(edgeProject, { dueDate: '2051-06-15' });
        const byTeam = await getRoadmap(owner, { teamId: otherTeamId });
        expect(byTeam.projects.map((p) => p.id)).toEqual([edgeProject]);
        expect(byTeam.initiatives.map((i) => i.id)).toEqual([edge]);

        await setInitiativeHealth(owner, edge, 'AT_RISK');
        const byHealth = await getRoadmap(owner, { health: 'AT_RISK' });
        expect(byHealth.initiatives.map((i) => i.id)).toEqual([edge]);
        expect(byHealth.initiatives[0]!.health).toBe('AT_RISK');

        const doomedGoal = (await createGoal(owner, { title: 'Doomed' })).id;
        await deleteGoal(owner, doomedGoal);
        expect(await reasonOf(getRoadmap(owner, { goalId: doomedGoal }))).toBe('GOAL_NOT_FOUND');
        expect(await reasonOf(getRoadmap(owner, { initiativeId: 'c000000000000000000000000' }))).toBe('INITIATIVE_NOT_FOUND');
    });

    it('a project of a deleted initiative shows under "No initiative"', async () => {
        const doomed = (await createInitiative(owner, { name: 'Doomed initiative' })).id;
        const orphan = await project('Orphan', { initiativeId: doomed });
        await deleteInitiative(owner, doomed);
        const r = await getRoadmap(owner);
        expect(r.projects.find((p) => p.id === orphan)).toMatchObject({ initiativeId: null });
        expect(r.initiatives.some((i) => i.id === doomed)).toBe(false);
    });

    it('asks `pm_projects.view` beside `pm_goals.view`', async () => {
        const perms = viewer.appPermissions;
        const goalsOnly: RequestContext = { ...viewer, appPermissions: { ...perms, pm_projects: { ...perms.pm_projects, view: false } } };
        expect(await reasonOf(getRoadmap(goalsOnly))).toBe('PM_PROJECTS_VIEW_REQUIRED');
        const noGoals: RequestContext = { ...viewer, appPermissions: { ...perms, pm_goals: { view: false, manage: false } } };
        expect(await reasonOf(getRoadmap(noGoals))).toBe('PM_GOALS_VIEW_REQUIRED');
    });

    it('gives the page the goals, initiatives and teams its filters offer, and a 404 to a reader without `pm_projects.view`', async () => {
        mockCtx = viewer;
        const { options } = await roadmapPageContext(A);
        const { initiatives } = await getRoadmap(owner);
        expect(options.initiatives.map((i) => i.id)).toEqual(expect.arrayContaining(initiatives.map((i) => i.id)));
        expect(options.goals.length).toBeGreaterThan(0);
        expect(options.teams.length).toBeGreaterThan(0);
        const perms = viewer.appPermissions;
        mockCtx = { ...viewer, appPermissions: { ...perms, pm_projects: { ...perms.pm_projects, view: false } } };
        await expect(roadmapPageContext(A)).rejects.toThrow('NEXT_NOT_FOUND');
    });

    it('refuses an unknown status or health', async () => {
        expect(await reasonOf(getRoadmap(owner, { status: 'ACTIVE' }))).toMatch(/400/);
        expect(await reasonOf(getRoadmap(owner, { health: 'RED' }))).toMatch(/400/);
    });

    it('leaves the undated item where it is: the roadmap writes nothing', async () => {
        const before = await prisma.workItem.findUniqueOrThrow({ where: { id: ids.p1Undated }, select: { version: true, startDate: true, dueDate: true } });
        await getRoadmap(owner, { groupBy: 'goal' });
        expect(await prisma.workItem.findUniqueOrThrow({ where: { id: ids.p1Undated }, select: { version: true, startDate: true, dueDate: true } })).toEqual(before);
        expect(await prisma.auditLog.count({ where: { tenantId: A, action: { contains: 'ROADMAP' } } })).toBe(0);
    });
});
