/**
 * The PM module's cycles, cycle schedules and the transition record
 * (Islestone module A6a), against a real database:
 *
 *   - what migration `20261219220000_pm_cycles_and_transitions` declares that
 *     Prisma cannot (the CHECKs, the no-overlap exclusion constraint, the
 *     trigger, the policies and the grants), read from the catalogue and
 *     proved by behaviour;
 *   - the transition record, written only by its trigger: one row per
 *     insert and per change of state, cycle, project or deletion, with the
 *     category before it, and nothing `app_user` can write;
 *   - the isolation every table carries: another workspace's rows, and a
 *     transaction whose context does not hold PM, see nothing;
 *   - the usecases the routes call: one-off cycles and their overlap, a
 *     schedule filling its windows, an item's cycle, an upcoming cycle's
 *     delete, a move to another team leaving the cycle, and who may do what;
 *   - an item's cycle in the views (A6c): the list's cycle filter with `none`
 *     and `current`, a create into a cycle, and the cycles the view
 *     configuration carries;
 *   - the burn-up read from the record (A6b), and the nightly rollover
 *     closing an ended cycle once and moving its unfinished items on.
 *
 * Islestone's `tests/integration/cycles-sql-constructs.test.ts` and
 * `cycles.test.ts`, same licensor, on the module's tables, keys and contexts.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { DB_AVAILABLE } from './db-helper';
import { runInTenantContext } from '@/lib/db-context';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { addDays, dayKey } from '@/app-layer/domain/pm/cycle';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createProject } from '@/app-layer/usecases/pm/project';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { listWorkflowStates } from '@/app-layer/usecases/pm/workflow-state';
import { createWorkItem, deleteWorkItem, getWorkItem, listWorkItems, setWorkItemState } from '@/app-layer/usecases/pm/work-item';
import { getPmWorkItemViewConfig } from '@/app-layer/usecases/pm/work-item-views';
import { moveWorkItemToProject } from '@/app-layer/usecases/pm/work-item-moves';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { rolloverWorkspaceCycles } from '@/app-layer/usecases/pm/cycle-rollover';
import { runPmCycleRollover } from '@/lib/modules/pm/jobs';
import {
    createCycle,
    cycleToday,
    deleteCycle,
    getCycle,
    getCycleBurnUp,
    getCycleSchedule,
    listCycles,
    setCycleSchedule,
    setWorkItemCycle,
    updateCycle,
} from '@/app-layer/usecases/pm/cycle';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-cy-a-${SUITE}`;
const B = `pm-cy-b-${SUITE}`;
const ORG = `pm-cy-org-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

const TABLES = ['CycleSchedule', 'Cycle', 'WorkItemTransition'];

/** A context of `key` in `tenantId`, holding `pmRole`'s keys. */
function as(key: string, pmRole: string | null, tenantId = A, inflectRole: Role = 'OWNER', heldModules: GrantedModuleId[] = ['PM']) {
    const moduleRoles = pmRole ? { PM: pmRole } : {};
    return makeRequestContext(inflectRole, {
        tenantId,
        tenantSlug: tenantId,
        userId: users[key],
        heldModules,
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
    });
}

const reason = (p: Promise<unknown>) =>
    p.then(
        () => 'written',
        (e: { details?: { reason?: string }; status?: number; message: string }) => e.details?.reason ?? `${e.status}: ${e.message}`,
    );
const refusal = (p: Promise<unknown>) => p.then(() => 'written', (e: Error) => e.message);

/** A day `n` days from today, `YYYY-MM-DD`. */
const day = (n: number) => dayKey(addDays(cycleToday(), n));

describeFn('the PM cycles and the transition record', () => {
    let teamId = '';
    let otherTeamId = '';
    let typeId = '';
    let projectId = '';
    let otherTeamProjectId = '';
    let doneId = '';

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const key of ['owner', 'viewer', 'ownerB']) {
            const email = `pm-cy-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
        }
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.owner, role: 'OWNER' } });
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.viewer, role: 'READER' } });
        await prisma.tenantMembership.create({ data: { tenantId: B, userId: users.ownerB, role: 'OWNER' } });
        const owner = as('owner', 'OWNER');
        teamId = (await createTeam(owner, { name: 'Core' })).id;
        otherTeamId = (await createTeam(owner, { name: 'Ops' })).id;
        typeId = (await listWorkItemTypes(owner))[0]!.id;
        projectId = (await createProject(owner, { teamId, name: 'Website', keyPrefix: 'WEB' })).id;
        otherTeamProjectId = (await createProject(owner, { teamId: otherTeamId, name: 'Runbooks', keyPrefix: 'RUN' })).id;
        doneId = (await listWorkflowStates(owner, teamId)).find((s) => s.category === 'DONE')!.id;
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
        await prisma.workItem.updateMany({ where: { tenantId: { in: [A, B] } }, data: { assigneeId: null, cycleId: null } });
        // The bells the writes above rang (A12b).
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

    describe('what the migration declares', () => {
        it('every table is in `pm`, forced, with the three canonical policies and the RESTRICTIVE module policy', async () => {
            const rows = await prisma.$queryRaw<Array<{ tablename: string; policyname: string; permissive: string }>>`
                SELECT tablename, policyname, permissive FROM pg_policies WHERE schemaname = 'pm' AND tablename = ANY(${TABLES})`;
            for (const t of TABLES) {
                const names = rows.filter((r) => r.tablename === t).map((r) => r.policyname).sort();
                expect({ t, names }).toEqual({ t, names: ['module_visibility', 'superuser_bypass', 'tenant_isolation', 'tenant_isolation_insert'] });
                expect({ t, kind: rows.find((r) => r.tablename === t && r.policyname === 'module_visibility')?.permissive }).toEqual({ t, kind: 'RESTRICTIVE' });
            }
            const forced = await prisma.$queryRaw<Array<{ relname: string }>>`
                SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = 'pm' AND c.relrowsecurity AND c.relforcerowsecurity AND c.relname = ANY(${TABLES})`;
            expect(forced.map((r) => r.relname).sort()).toEqual([...TABLES].sort());
        });

        it('app_user reads the transition record and writes none of it', async () => {
            const grants = await prisma.$queryRaw<Array<{ table_name: string; privilege_type: string }>>`
                SELECT table_name, privilege_type FROM information_schema.role_table_grants
                 WHERE table_schema = 'pm' AND grantee = 'app_user' AND table_name = ANY(${TABLES})`;
            const of = (t: string) => grants.filter((g) => g.table_name === t).map((g) => g.privilege_type).sort();
            expect(of('WorkItemTransition')).toEqual(['SELECT']);
            expect(of('Cycle')).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
            expect(of('CycleSchedule')).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
            const fn = await prisma.$queryRaw<Array<{ prosecdef: boolean }>>`
                SELECT p.prosecdef FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE n.nspname = 'pm' AND p.proname = 'work_item_transition_record'`;
            expect(fn).toEqual([{ prosecdef: true }]);
            const owner = as('owner', 'OWNER');
            const forged = runInTenantContext(owner, (db) =>
                db.$executeRawUnsafe(
                    `INSERT INTO "pm"."WorkItemTransition" ("tenantId", "workItemId", "projectId", "teamId", "stateId", "stateCategory", "deleted") VALUES ($1, 'x', 'x', 'x', 'x', 'DONE', false)`,
                    A,
                ),
            );
            expect(await refusal(forged)).toMatch(/permission denied/);
        });

        it("a team's cycles never overlap, end on or after their start and are numbered from 1, whatever wrote them", async () => {
            const base = { tenantId: A, teamId: otherTeamId };
            await prisma.cycle.create({ data: { ...base, number: 901, startsOn: new Date('2031-01-01'), endsOn: new Date('2031-01-14') } });
            expect(await refusal(prisma.cycle.create({ data: { ...base, number: 902, startsOn: new Date('2031-01-14'), endsOn: new Date('2031-01-20') } }))).toMatch(/Cycle_no_overlap|exclusion/i);
            expect(await refusal(prisma.cycle.create({ data: { ...base, number: 903, startsOn: new Date('2031-03-02'), endsOn: new Date('2031-03-01') } }))).toMatch(/Cycle_dates_ordered/);
            expect(await refusal(prisma.cycle.create({ data: { ...base, number: 0, startsOn: new Date('2031-05-01'), endsOn: new Date('2031-05-02') } }))).toMatch(/Cycle_number_positive/);
            // Another team's dates may coincide.
            await prisma.cycle.create({ data: { tenantId: A, teamId, number: 901, startsOn: new Date('2031-01-01'), endsOn: new Date('2031-01-14') } });
            await prisma.cycle.deleteMany({ where: { tenantId: A, number: { gte: 900 } } });
        });
    });

    describe('the transition record', () => {
        it('records an insert and every change of state, cycle, project or deletion, with the category before it', async () => {
            const owner = as('owner', 'OWNER');
            const cycle = await createCycle(owner, { teamId, startsOn: day(0), endsOn: day(13) });
            const item = await createWorkItem(owner, { projectId, typeId, title: 'Recorded' });
            await setWorkItemCycle(owner, item.id, { cycleId: cycle.id });
            await setWorkItemState(owner, item.id, { stateId: doneId });
            // A title change is not a transition.
            await prisma.workItem.update({ where: { id: item.id }, data: { title: 'Renamed' } });
            await deleteWorkItem(owner, item.id);
            const rows = await prisma.workItemTransition.findMany({ where: { tenantId: A, workItemId: item.id }, orderBy: [{ at: 'asc' }, { id: 'asc' }] });
            expect(rows.map((r) => [r.fromStateCategory, r.stateCategory, r.cycleId, r.deleted])).toEqual([
                [null, 'UNSTARTED', null, false],
                ['UNSTARTED', 'UNSTARTED', cycle.id, false],
                ['UNSTARTED', 'DONE', cycle.id, false],
                ['DONE', 'DONE', cycle.id, true],
            ]);
            // The rows outlive the item: the purge's delete leaves them.
            await prisma.workItem.update({ where: { id: item.id }, data: { cycleId: null } });
            await prisma.workItem.delete({ where: { id: item.id } });
            expect(await prisma.workItemTransition.count({ where: { tenantId: A, workItemId: item.id } })).toBe(5);
            await prisma.cycle.delete({ where: { id: cycle.id } });
        });
    });

    describe('isolation', () => {
        beforeAll(async () => {
            const ownerB = as('ownerB', 'OWNER', B);
            const teamB = await createTeam(ownerB, { name: 'B team' });
            const projectB = await createProject(ownerB, { teamId: teamB.id, name: 'B', keyPrefix: 'BBB' });
            const typeB = (await listWorkItemTypes(ownerB))[0]!.id;
            await setCycleSchedule(ownerB, teamB.id, { enabled: true, lengthWeeks: 2, firstStartsOn: day(0), upcomingCount: 1, rollover: 'NEXT_CYCLE' });
            await createWorkItem(ownerB, { projectId: projectB.id, typeId: typeB, title: 'B item' });
        });

        async function counts(tenantId: string, heldModules: GrantedModuleId[]) {
            return runInTenantContext(as('owner', 'OWNER', tenantId, 'OWNER', heldModules), async (db) => {
                const out: Record<string, number> = {};
                for (const t of TABLES) {
                    // guardrail-allow: n+1 — one count per table of a fixed list, in a test.
                    const rows = await db.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "pm"."${t}" WHERE "tenantId" = $1`, B);
                    out[t] = Number(rows[0]!.n);
                }
                return out;
            });
        }

        it("another workspace sees none of B's rows, and a context without PM none of its own", async () => {
            expect(await counts(A, ['PM'])).toEqual({ CycleSchedule: 0, Cycle: 0, WorkItemTransition: 0 });
            const own = await counts(B, ['PM']);
            expect(own.CycleSchedule).toBe(1);
            expect(own.Cycle).toBe(2);
            expect(own.WorkItemTransition).toBe(1);
            expect(await counts(B, ['CRM'])).toEqual({ CycleSchedule: 0, Cycle: 0, WorkItemTransition: 0 });
        });

        it("A's usecases do not find B's cycles", async () => {
            const bCycle = (await prisma.cycle.findFirst({ where: { tenantId: B }, select: { id: true } }))!.id;
            expect(await reason(getCycle(as('owner', 'OWNER'), bCycle))).toBe('404: Cycle not found');
            expect((await listCycles(as('owner', 'OWNER'))).some((c) => c.id === bCycle)).toBe(false);
        });
    });

    describe('cycles and schedules', () => {
        it('a one-off cycle: ends today or later, overlaps none of the team, numbered after the last', async () => {
            const owner = as('owner', 'OWNER');
            const first = await createCycle(owner, { teamId, name: ' Launch ', startsOn: day(30), endsOn: day(43) });
            expect(first).toMatchObject({ name: 'Launch', status: 'upcoming', counts: { scope: 0, started: 0, completed: 0 } });
            expect(await reason(createCycle(owner, { teamId, startsOn: day(40), endsOn: day(50) }))).toBe('CYCLE_OVERLAP');
            expect(await reason(createCycle(owner, { teamId, startsOn: day(-20), endsOn: day(-10) }))).toBe('400: A new cycle must end today or later.');
            expect(await reason(createCycle(owner, { teamId, startsOn: day(60), endsOn: day(60 + 112) }))).toBe('400: A cycle lasts at most 112 days.');
            const second = await createCycle(owner, { teamId, startsOn: day(44), endsOn: day(57) });
            expect(second.number).toBe(first.number + 1);
            const moved = await updateCycle(owner, second.id, { endsOn: day(58) });
            expect(moved.endsOn).toBe(day(58));
            expect((await deleteCycle(owner, second.id)).deleted).toBe(true);
            await deleteCycle(owner, first.id);
        });

        it('a module VIEWER reads cycles and changes none; its refusal is audited', async () => {
            const viewer = as('viewer', 'VIEWER');
            expect(Array.isArray(await listCycles(viewer))).toBe(true);
            expect(await reason(createCycle(viewer, { teamId, startsOn: day(70), endsOn: day(80) }))).toBe('PM_CYCLES_MANAGE_REQUIRED');
            const denied = await prisma.auditLog.count({ where: { tenantId: A, userId: users.viewer, action: 'AUTHZ_DENIED' } });
            expect(denied).toBeGreaterThan(0);
            expect(await reason(listCycles(as('viewer', null)))).toBe('PM_CYCLES_VIEW_REQUIRED');
        });

        it('a schedule fills the current window and the upcoming ones, and a re-save replaces only its own empty cycles', async () => {
            const owner = as('owner', 'OWNER');
            expect((await getCycleSchedule(owner, otherTeamId)).saved).toBe(false);
            const saved = await setCycleSchedule(owner, otherTeamId, { enabled: true, lengthWeeks: 1, firstStartsOn: day(0), upcomingCount: 2, rollover: 'NO_CYCLE' });
            expect(saved).toMatchObject({ saved: true, created: 3, replaced: 0, rollover: 'NO_CYCLE' });
            const cycles = await listCycles(owner, { teamId: otherTeamId });
            expect(cycles.map((c) => c.status).sort()).toEqual(['current', 'upcoming', 'upcoming']);
            // An item in one upcoming scheduled cycle keeps it through a re-save.
            const upcoming = cycles.filter((c) => c.status === 'upcoming').sort((a, b) => (a.startsOn < b.startsOn ? -1 : 1));
            const item = await createWorkItem(owner, { projectId: otherTeamProjectId, typeId, title: 'Planned' });
            await setWorkItemCycle(owner, item.id, { cycleId: upcoming[0]!.id });
            const again = await setCycleSchedule(owner, otherTeamId, { enabled: true, lengthWeeks: 1, firstStartsOn: day(0), upcomingCount: 2, rollover: 'NO_CYCLE' });
            expect(again.replaced).toBe(1);
            expect((await listCycles(owner, { teamId: otherTeamId })).some((c) => c.id === upcoming[0]!.id)).toBe(true);
            // The upcoming cycle's delete takes its item out first.
            expect(await deleteCycle(owner, upcoming[0]!.id)).toEqual({ deleted: true, clearedItems: 1 });
            expect((await getWorkItem(owner, item.id)).cycleId).toBeNull();
            const current = (await listCycles(owner, { teamId: otherTeamId })).find((c) => c.status === 'current')!;
            expect(await reason(deleteCycle(owner, current.id))).toBe('CYCLE_NOT_UPCOMING');
        });

        it("an item takes a live cycle of its own team only, and a move to another team leaves it", async () => {
            const owner = as('owner', 'OWNER');
            const cycle = await createCycle(owner, { teamId, startsOn: day(90), endsOn: day(100) });
            const otherCycle = (await listCycles(owner, { teamId: otherTeamId }))[0]!;
            const item = await createWorkItem(owner, { projectId, typeId, title: 'Scoped' });
            expect(await reason(setWorkItemCycle(owner, item.id, { cycleId: otherCycle.id }))).toMatch(/^400: .* belongs to another team\.$/);
            const planned = await setWorkItemCycle(owner, item.id, { cycleId: cycle.id }, item.version);
            expect(planned).toMatchObject({ cycleId: cycle.id, version: item.version + 1 });
            expect(await reason(setWorkItemCycle(owner, item.id, { cycleId: null }, item.version))).toBe('VERSION_CONFLICT');
            expect((await getCycle(owner, cycle.id)).counts.scope).toBe(1);
            const moved = await moveWorkItemToProject(owner, item.id, { projectId: otherTeamProjectId });
            expect(moved.item.cycleId).toBeNull();
            await prisma.cycle.update({ where: { id: cycle.id }, data: { completedAt: new Date() } });
            const back = await createWorkItem(owner, { projectId, typeId, title: 'Late' });
            expect(await reason(setWorkItemCycle(owner, back.id, { cycleId: cycle.id }))).toBe('CYCLE_COMPLETED');
            expect(await reason(updateCycle(owner, cycle.id, { name: 'Closed' }))).toBe('CYCLE_COMPLETED');
        });
    });

    describe('the burn-up and the rollover', () => {
        it("the burn-up counts the cycle's items from the record, and an upcoming cycle has no points", async () => {
            const owner = as('owner', 'OWNER');
            const ship = await createTeam(owner, { name: 'Ship' });
            const shipProject = await createProject(owner, { teamId: ship.id, name: 'Releases', keyPrefix: 'SHP' });
            const shipDone = (await listWorkflowStates(owner, ship.id)).find((st) => st.category === 'DONE')!.id;
            const current = await createCycle(owner, { teamId: ship.id, startsOn: day(-3), endsOn: day(10) });
            const items = [];
            for (const title of ['One', 'Two', 'Three']) {
                // guardrail-allow: n+1 — three items, in a test.
                const it = await createWorkItem(owner, { projectId: shipProject.id, typeId, title });
                await setWorkItemCycle(owner, it.id, { cycleId: current.id });
                items.push(it);
            }
            await setWorkItemState(owner, items[0]!.id, { stateId: shipDone });
            const burn = await getCycleBurnUp(owner, current.id);
            expect(burn.truncated).toBe(false);
            expect(burn.points.map((p) => p.date)).toEqual([day(-3), day(-2), day(-1), day(0)]);
            expect(burn.points[3]).toMatchObject({ scope: 3, completed: 1 });
            expect(burn.points[0]).toMatchObject({ scope: 0, completed: 0 });

            const upcoming = await createCycle(owner, { teamId: ship.id, startsOn: day(11), endsOn: day(20) });
            expect(await getCycleBurnUp(owner, upcoming.id)).toEqual({ points: [], truncated: false, measure: 'items', measures: ['items'] });
            expect(await reason(getCycleBurnUp(as('viewer', null), current.id))).toBe('PM_CYCLES_VIEW_REQUIRED');

            // An archived project's item stays behind; a deleted one too.
            const archived = await createProject(owner, { teamId: ship.id, name: 'Old', keyPrefix: 'OLD' });
            const kept = await createWorkItem(owner, { projectId: archived.id, typeId, title: 'Kept' });
            await setWorkItemCycle(owner, kept.id, { cycleId: current.id });
            await prisma.project.update({ where: { id: archived.id }, data: { archivedAt: new Date() } });
            await deleteWorkItem(owner, items[2]!.id);

            // The cycle ends yesterday: the rollover closes it once and moves
            // its one live, unfinished item to the next cycle.
            await prisma.cycle.update({ where: { id: current.id }, data: { startsOn: new Date(`${day(-8)}T00:00:00Z`), endsOn: new Date(`${day(-1)}T00:00:00Z`) } });
            const first = await runPmCycleRollover({ tenantId: A });
            expect(first.cyclesClosed).toBe(1);
            expect(first.itemsMoved).toBe(1);
            const after = await prisma.workItem.findMany({ where: { tenantId: A, id: { in: [...items.map((i) => i.id), kept.id] } }, select: { id: true, cycleId: true } });
            const cycleOf = new Map(after.map((r) => [r.id, r.cycleId]));
            expect(cycleOf.get(items[0]!.id)).toBe(current.id);
            expect(cycleOf.get(items[1]!.id)).toBe(upcoming.id);
            expect(cycleOf.get(items[2]!.id)).toBe(current.id);
            expect(cycleOf.get(kept.id)).toBe(current.id);
            expect((await getCycle(owner, current.id)).status).toBe('completed');
            const completed = await prisma.auditLog.findMany({ where: { tenantId: A, action: 'CYCLE_COMPLETED', entityId: current.id }, select: { userId: true } });
            expect(completed).toHaveLength(1);
            expect(completed[0]!.userId).not.toBe(users.owner);
            expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'WORK_ITEM_CYCLE_CHANGED', entityId: items[1]!.id } })).toBe(2);

            // A second run the same day, the usecase called directly, closes and moves nothing.
            const second = await rolloverWorkspaceCycles(await buildTenantSystemJobContext({ tenantId: A, job: 'pm-cycle-rollover' }));
            expect(second).toMatchObject({ cyclesClosed: 0, itemsMoved: 0 });
        });
    });

    describe("an item's cycle in the views", () => {
        it('the list filters by cycle ids, none and current, a create joins a cycle, and the configuration names the cycles', async () => {
            const owner = as('owner', 'OWNER');
            const plan = await createTeam(owner, { name: 'Plan' });
            const planProject = await createProject(owner, { teamId: plan.id, name: 'Planning', keyPrefix: 'PLN' });
            const now = await createCycle(owner, { teamId: plan.id, startsOn: day(-2), endsOn: day(5) });
            const later = await createCycle(owner, { teamId: plan.id, startsOn: day(6), endsOn: day(12) });
            const inNow = await createWorkItem(owner, { projectId: planProject.id, typeId, title: 'Now', cycleId: now.id });
            expect(inNow.cycleId).toBe(now.id);
            await createWorkItem(owner, { projectId: planProject.id, typeId, title: 'Later', cycleId: later.id });
            await createWorkItem(owner, { projectId: planProject.id, typeId, title: 'Outside' });
            // Another team's cycle, or a completed one, takes no new item.
            const other = (await listCycles(owner, { teamId: otherTeamId }))[0]!;
            expect(await reason(createWorkItem(owner, { projectId: planProject.id, typeId, title: 'X', cycleId: other.id }))).toMatch(/^400: .* belongs to another team\.$/);

            const ids = async (cycleId: string) =>
                (await listWorkItems(owner, { projectId: planProject.id, cycleId })).items.map((i) => i.title).sort();
            expect(await ids(now.id)).toEqual(['Now']);
            expect(await ids('none')).toEqual(['Outside']);
            expect(await ids(`none,${later.id}`)).toEqual(['Later', 'Outside']);
            expect(await ids('current')).toEqual(['Now']);
            expect(await ids('current,none')).toEqual(['Now', 'Outside']);

            const config = await getPmWorkItemViewConfig(owner);
            expect(config.cycles.filter((c) => c.teamId === plan.id).map((c) => c.status)).toEqual(['upcoming', 'current']);
            // A module VIEWER reads them too (it holds `pm_cycles.view`).
            expect((await getPmWorkItemViewConfig(as('viewer', 'VIEWER'))).cycles.length).toBeGreaterThan(0);
        });
    });
});
