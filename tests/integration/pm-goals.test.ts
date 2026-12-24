/**
 * The PM module's goals and initiatives (Islestone module A16), against a real
 * database:
 *
 *   - what migration `20261231100000_pm_goals` declares that Prisma cannot,
 *     read from the catalogue and proved by its bite: the four column-scoped
 *     `ON DELETE SET NULL` keys, the CHECKs, the partial progress index, the
 *     policies and the grants;
 *   - the isolation both tables carry: another workspace's rows, and a
 *     transaction whose context does not hold PM, see and change nothing;
 *   - the tree: no cycle, at most three levels (deleted goals counted), new
 *     links refused to deleted (404) and archived (409) goals, two goals moved
 *     under each other at once;
 *   - archive (Completed or Cancelled only; read-only while archived), delete
 *     as a group with links kept, restore through the group's root only and
 *     under a live parent only;
 *   - the lead: a member of the module, a Viewer included, a Guest not;
 *     cleared on member removal, deleted rows included, audited;
 *   - a project's initiative: versioned, audited, refused for a deleted or
 *     archived one, `pm_goals.view` asked to name one;
 *   - progress: an initiative's projects (archived ones counted, deleted ones
 *     and cancelled items not), a goal's subtree over both paths, each item
 *     once; "late"; the late milestones of an initiative's projects;
 *   - health: a person's act, never tied to the status, its history from the
 *     audit trail, a key's and a job's refusal audited;
 *   - the purge past the window, every link cleared by the database;
 *   - who may do what, and the audit chain;
 *   - what the browser's pages read on the server (A16d): the goals and
 *     initiatives lists, a goal's and an initiative's page with the choices
 *     and the writes each offers, and the 404s.
 *
 * Islestone's `tests/integration/goals.test.ts` and
 * `goals-progress-health.test.ts`, same licensor, on the module's tables, keys
 * and contexts. An item's own goal is written by the owning client here; its
 * usecases (A16b) are `pm-item-goals.test.ts`'s.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { DB_AVAILABLE } from './db-helper';
import { verifyAuditChain } from '@/lib/audit';
import { runInTenantContext } from '@/lib/db-context';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { addDays, dayKey } from '@/app-layer/domain/pm/cycle';
import { cycleToday } from '@/app-layer/usecases/pm/cycle';
import { createGoal, deleteGoal, getGoal, listGoals, listViewGoals, restoreGoal, setGoalArchived, updateGoal } from '@/app-layer/usecases/pm/goal';
import { setGoalHealth, setInitiativeHealth } from '@/app-layer/usecases/pm/goal-health';
import { GOAL_PURGE_DAYS, purgeWorkspaceGoals } from '@/app-layer/usecases/pm/goal-purge';
import { lockGoalTree } from '@/app-layer/usecases/pm/goal-tree-lock';
import {
    createInitiative,
    deleteInitiative,
    getInitiative,
    listInitiatives,
    restoreInitiative,
    setInitiativeArchived,
    setProjectInitiative,
    updateInitiative,
} from '@/app-layer/usecases/pm/initiative';
import { createMilestone } from '@/app-layer/usecases/pm/milestone';
import { createProject, deleteProject, getProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, deleteWorkItem, setWorkItemState } from '@/app-layer/usecases/pm/work-item';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { goalPageContext, goalsPageContext, initiativePageContext, initiativesPageContext, roadmapPageContext } from '@/lib/pm/server/goal-pages.server';

// The page readers resolve their context from the session; here a test names it.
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
const A = `pm-gl-a-${SUITE}`;
const B = `pm-gl-b-${SUITE}`;
const ORG = `pm-gl-org-${SUITE}`;
const DAY = 86_400_000;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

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
const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status?: number }) => e.status ?? 500);
const refusal = (p: Promise<unknown>) => p.then(() => 'written', (e: Error) => e.message);

describeFn('the PM goals and initiatives', () => {
    let teamId = '';
    let typeId = '';
    let projectId = '';
    const states: Record<string, string> = {};
    let seq = 0;
    const owner = () => as('owner', 'OWNER');
    const member = () => as('member', 'MEMBER');
    const viewer = () => as('viewer', 'VIEWER');
    const guest = () => as('guest', 'GUEST');
    const k = (n: number) => dayKey(addDays(cycleToday(), n));

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const [key, tenantId, role, pmRole] of [
            ['owner', A, 'OWNER', 'OWNER'],
            ['member', A, 'EDITOR', 'MEMBER'],
            ['viewer', A, 'READER', 'VIEWER'],
            ['guest', A, 'READER', 'GUEST'],
            ['leaver', A, 'EDITOR', 'MEMBER'],
            ['ownerB', B, 'OWNER', 'OWNER'],
        ] as const) {
            const email = `pm-gl-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
            await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role } });
            if (pmRole === 'GUEST') await prisma.tenantModuleRole.create({ data: { tenantId, userId: users[key]!, module: 'PM', role: 'GUEST' } });
        }
        const team = await createTeam(owner(), { name: 'Core' });
        teamId = team.id;
        for (const c of ['DONE', 'STARTED', 'CANCELLED'] as const) states[c] = team.workflowStates.find((s) => s.category === c)!.id;
        projectId = (await createProject(owner(), { teamId, name: 'Goals', keyPrefix: 'GOL' })).id;
        typeId = (await listWorkItemTypes(owner()))[0]!.id;
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
        await prisma.notification.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.workItem.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.goal.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.initiative.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    const project = async (initiativeId?: string, dueDate?: string) => {
        seq += 1;
        return (await createProject(owner(), { teamId, name: `P${seq}`, keyPrefix: `PG${seq}`, ...(initiativeId ? { initiativeId } : {}), ...(dueDate ? { dueDate } : {}) })).id;
    };
    /** Items of a project in the given categories, optionally naming a goal directly. */
    const items = async (inProject: string, cats: Array<'OPEN' | 'STARTED' | 'DONE' | 'CANCELLED'>, goalId?: string) => {
        const ids: string[] = [];
        for (const c of cats) {
            const it = await createWorkItem(owner(), { projectId: inProject, typeId, title: `${c} ${++seq}` });
            if (c !== 'OPEN') await setWorkItemState(owner(), it.id, { stateId: states[c]! });
            if (goalId) await prisma.workItem.update({ where: { id: it.id }, data: { goalId } });
            ids.push(it.id);
        }
        return ids;
    };

    describe('what the migration declares', () => {
        it('both tables are in `pm`, forced, with the canonical policies, the RESTRICTIVE module policy and the grants', async () => {
            const rows = await prisma.$queryRaw<Array<{ tablename: string; policyname: string; permissive: string }>>`
                SELECT tablename, policyname, permissive FROM pg_policies WHERE schemaname = 'pm' AND tablename IN ('Goal', 'Initiative')`;
            for (const table of ['Goal', 'Initiative']) {
                const own = rows.filter((r) => r.tablename === table);
                expect(own.map((r) => r.policyname).sort()).toEqual(['module_visibility', 'superuser_bypass', 'tenant_isolation', 'tenant_isolation_insert']);
                expect(own.find((r) => r.policyname === 'module_visibility')?.permissive).toBe('RESTRICTIVE');
            }
            const forced = await prisma.$queryRaw<Array<{ relname: string }>>`
                SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = 'pm' AND c.relrowsecurity AND c.relforcerowsecurity AND c.relname IN ('Goal', 'Initiative') ORDER BY c.relname`;
            expect(forced.map((r) => r.relname)).toEqual(['Goal', 'Initiative']);
            const grants = await prisma.$queryRaw<Array<{ table_name: string; privilege_type: string }>>`
                SELECT table_name::text, privilege_type::text FROM information_schema.role_table_grants
                 WHERE table_schema = 'pm' AND grantee = 'app_user' AND table_name IN ('Goal', 'Initiative') ORDER BY table_name, privilege_type`;
            for (const table of ['Goal', 'Initiative']) {
                expect(grants.filter((g) => g.table_name === table).map((g) => g.privilege_type)).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
            }
        });

        it('four SET NULL keys, each clearing only its own column', async () => {
            const rows = await prisma.$queryRaw<Array<{ conname: string; deltype: string; cols: string[] }>>`
                SELECT c.conname::text AS conname, c.confdeltype::text AS deltype,
                       ARRAY(SELECT a.attname::text FROM unnest(c.confdelsetcols) n JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = n) AS cols
                  FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
                 WHERE n.nspname = 'pm'
                   AND c.conname IN ('Goal_parentId_tenantId_fkey', 'Initiative_goalId_tenantId_fkey', 'Project_initiativeId_tenantId_fkey', 'WorkItem_goalId_tenantId_fkey')
                 ORDER BY c.conname`;
            expect(rows).toEqual([
                { conname: 'Goal_parentId_tenantId_fkey', deltype: 'n', cols: ['parentId'] },
                { conname: 'Initiative_goalId_tenantId_fkey', deltype: 'n', cols: ['goalId'] },
                { conname: 'Project_initiativeId_tenantId_fkey', deltype: 'n', cols: ['initiativeId'] },
                { conname: 'WorkItem_goalId_tenantId_fkey', deltype: 'n', cols: ['goalId'] },
            ]);
        });

        it('the CHECKs bite whatever the writer; the partial progress index names its predicate', async () => {
            const at = new Date();
            const base = { tenantId: A, createdByUserId: users.owner! };
            expect(await refusal(prisma.goal.create({ data: { ...base, title: '' } }))).toMatch(/Goal_title_length/);
            expect(await refusal(prisma.goal.create({ data: { ...base, title: 'x'.repeat(201) } }))).toMatch(/Goal_title_length/);
            expect(await refusal(prisma.initiative.create({ data: { ...base, name: 'x'.repeat(121) } }))).toMatch(/Initiative_name_length/);
            expect(await refusal(prisma.goal.create({ data: { ...base, title: 'archived but planned', archivedAt: at } }))).toMatch(/Goal_archived_finished_only/);
            expect(await refusal(prisma.initiative.create({ data: { ...base, name: 'archived but started', status: 'STARTED', archivedAt: at } }))).toMatch(/Initiative_archived_finished_only/);
            expect(await refusal(prisma.goal.create({ data: { ...base, title: 'half deleted', deletedAt: at } }))).toMatch(/Goal_deletion_group/);
            expect(await refusal(prisma.initiative.create({ data: { ...base, name: 'half deleted', deletionId: 'd' } }))).toMatch(/Initiative_deletion_group/);
            const g = await prisma.goal.create({ data: { ...base, title: 'self' } });
            expect(await refusal(prisma.goal.update({ where: { id: g.id }, data: { parentId: g.id } }))).toMatch(/Goal_not_own_parent/);
            await prisma.goal.delete({ where: { id: g.id } });
            const [index] = await prisma.$queryRaw<Array<{ def: string }>>`
                SELECT indexdef::text AS def FROM pg_indexes WHERE schemaname = 'pm' AND indexname = 'WorkItem_progress_project_path'`;
            expect(index?.def).toContain('("tenantId", "projectId", "stateCategory")');
            expect(index?.def).toMatch(/"deletedAt" IS NULL.*"stateCategory" <> 'CANCELLED'/);
        });
    });

    describe('isolation', () => {
        it("a workspace reads, changes, deletes and plants nothing of another's; without PM nothing is seen", async () => {
            const g = await createGoal(owner(), { title: 'Isolated goal' });
            const i = await createInitiative(owner(), { name: 'Isolated initiative', goalId: g.id });
            const outsider = as('ownerB', 'OWNER', B);
            const noModule = as('owner', 'OWNER', A, 'OWNER', []);
            for (const ctx of [outsider, noModule]) {
                expect(await runInTenantContext(ctx, (db) => db.goal.count({ where: { id: g.id } }))).toBe(0);
                expect(await runInTenantContext(ctx, (db) => db.initiative.count({ where: { id: i.id } }))).toBe(0);
                expect((await runInTenantContext(ctx, (db) => db.goal.updateMany({ where: { id: g.id }, data: { title: 'Taken' } }))).count).toBe(0);
                expect((await runInTenantContext(ctx, (db) => db.initiative.updateMany({ where: { id: i.id }, data: { name: 'Taken' } }))).count).toBe(0);
                expect((await runInTenantContext(ctx, (db) => db.goal.deleteMany({ where: { id: g.id } }))).count).toBe(0);
                expect((await runInTenantContext(ctx, (db) => db.initiative.deleteMany({ where: { id: i.id } }))).count).toBe(0);
                await expect(runInTenantContext(ctx, (db) => db.goal.create({ data: { tenantId: A, title: 'Planted', createdByUserId: users.ownerB! } }))).rejects.toThrow();
                await expect(runInTenantContext(ctx, (db) => db.initiative.create({ data: { tenantId: A, name: 'Planted', createdByUserId: users.ownerB! } }))).rejects.toThrow();
            }
            // The composite key refuses another workspace's goal, whatever the writer.
            const theirs = await createGoal(outsider, { title: 'Theirs' });
            await expect(prisma.initiative.update({ where: { id: i.id }, data: { goalId: theirs.id } })).rejects.toThrow();
            expect(await reason(createInitiative(owner(), { name: 'Cross', goalId: theirs.id }))).toBe('GOAL_NOT_FOUND');
            expect(await reason(getGoal(outsider, g.id))).toBe('GOAL_NOT_FOUND');
        });
    });

    describe('the tree', () => {
        it('nests at most three levels, deleted goals counted, and refuses a cycle', async () => {
            const a = await createGoal(member(), { title: 'Level 1' });
            const b = await createGoal(member(), { title: 'Level 2', parentId: a.id });
            const c = await createGoal(member(), { title: 'Level 3', parentId: b.id });
            expect(await reason(createGoal(member(), { title: 'Level 4', parentId: c.id }))).toBe('GOAL_TOO_DEEP');
            expect(await reason(updateGoal(member(), a.id, { parentId: c.id }))).toBe('GOAL_WOULD_CYCLE');
            expect(await reason(updateGoal(member(), a.id, { parentId: a.id }))).toBe('GOAL_WOULD_CYCLE');
            const d = await createGoal(member(), { title: 'Another root' });
            const e = await createGoal(member(), { title: 'Its child', parentId: d.id });
            // Moving d (height 2) under b (level 2) would make four levels, its child deleted or not.
            expect(await reason(updateGoal(member(), d.id, { parentId: b.id }))).toBe('GOAL_TOO_DEEP');
            await deleteGoal(member(), e.id);
            expect(await reason(updateGoal(member(), d.id, { parentId: b.id }))).toBe('GOAL_TOO_DEEP');
            expect((await updateGoal(member(), d.id, { parentId: a.id })).parentId).toBe(a.id);
            expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'GOAL_MOVED', entityId: d.id } })).toBe(1);
        });

        it('a new link to a deleted goal is 404, to an archived one 409; a goal under an archived parent stays', async () => {
            const parent = await createGoal(member(), { title: 'Done parent', status: 'COMPLETED' });
            const child = await createGoal(member(), { title: 'Child of done', parentId: parent.id });
            await setGoalArchived(member(), parent.id, true);
            expect((await getGoal(member(), child.id)).ancestors.map((g) => g.id)).toEqual([parent.id]);
            expect(await reason(createGoal(member(), { title: 'New child', parentId: parent.id }))).toBe('GOAL_ARCHIVED');
            expect(await reason(createInitiative(member(), { name: 'Under archived', goalId: parent.id }))).toBe('GOAL_ARCHIVED');
            const gone = await createGoal(member(), { title: 'Gone' });
            await deleteGoal(member(), gone.id);
            expect(await reason(createGoal(member(), { title: 'Under gone', parentId: gone.id }))).toBe('GOAL_NOT_FOUND');
            expect(await reason(getGoal(member(), gone.id))).toBe('GOAL_NOT_FOUND');
        });

        it('two goals moved under each other at once: one moves, the other is refused; the lock asks for the queue', async () => {
            const x = await createGoal(member(), { title: 'Ex' });
            const y = await createGoal(member(), { title: 'Why' });
            const outcomes = await Promise.all([reason(updateGoal(member(), x.id, { parentId: y.id })), reason(updateGoal(member(), y.id, { parentId: x.id }))]);
            expect(outcomes.sort()).toEqual(['GOAL_WOULD_CYCLE', 'written']);
            await expect(runInTenantContext(owner(), (db) => lockGoalTree(db, A))).rejects.toThrow('inGoalTreeQueue');
        });
    });

    describe('fields, status, archive, delete and restore', () => {
        it('a title or description change names its version; text is sanitised, the description encrypted and never audited', async () => {
            const g = await createGoal(member(), { title: '  Ship <b>the</b> beta  ', description: 'Why <script>x</script> it matters', dueDate: k(30) });
            expect(g.title).not.toContain('<b>');
            expect(g.description).not.toContain('<script>');
            expect([g.dueDate, g.status, g.health]).toEqual([k(30), 'PLANNED', null]);
            expect(await status(updateGoal(member(), g.id, { title: 'Renamed' }))).toBe(428);
            const done = await updateGoal(member(), g.id, { status: 'COMPLETED' });
            const again = await updateGoal(member(), g.id, { status: 'STARTED' });
            expect([done.status, again.status]).toEqual(['COMPLETED', 'STARTED']);
            expect(await reason(updateGoal(member(), g.id, { title: 'Stale' }, 1))).toBe('VERSION_CONFLICT');
            const renamed = await updateGoal(member(), g.id, { title: 'Renamed', description: 'New why' }, again.version);
            expect([renamed.title, renamed.description]).toEqual(['Renamed', 'New why']);
            expect(JSON.stringify(await prisma.auditLog.findMany({ where: { tenantId: A, entityId: g.id } }))).not.toContain('New why');
            const raw = await prisma.$queryRaw<Array<{ description: string }>>`SELECT "description" FROM pm."Goal" WHERE "id" = ${g.id}`;
            expect(raw[0]?.description).toMatch(/^v[12]:/);
            const i = await createInitiative(member(), { name: 'Encrypted', description: 'Set apart' });
            const rawInitiative = await prisma.$queryRaw<Array<{ description: string }>>`SELECT "description" FROM pm."Initiative" WHERE "id" = ${i.id}`;
            expect(rawInitiative[0]?.description).toMatch(/^v[12]:/);
            expect(await status(updateInitiative(member(), i.id, { name: 'No version' }))).toBe(428);
            expect((await updateInitiative(member(), i.id, { name: 'With one' }, i.version)).name).toBe('With one');
        });

        it('archives only a Completed or Cancelled goal; an archived one is read-only and leaves the list', async () => {
            const g = await createGoal(member(), { title: 'To archive' });
            expect(await reason(setGoalArchived(member(), g.id, true))).toBe('GOAL_NOT_FINISHED');
            await updateGoal(member(), g.id, { status: 'CANCELLED' });
            expect((await setGoalArchived(member(), g.id, true)).archived).toBe(true);
            expect(await reason(updateGoal(member(), g.id, { status: 'STARTED' }))).toBe('ARCHIVED');
            expect((await listGoals(member())).goals.map((x) => x.id)).not.toContain(g.id);
            expect((await listGoals(member(), { archived: 'true' })).goals.map((x) => x.id)).toContain(g.id);
            expect((await setGoalArchived(member(), g.id, false)).archived).toBe(false);
            const i = await createInitiative(member(), { name: 'To archive' });
            expect(await reason(setInitiativeArchived(member(), i.id, true))).toBe('INITIATIVE_NOT_FINISHED');
        });

        it('deletes a goal with the goals below it and their initiatives as one group, links kept; restores through the root only', async () => {
            const root = await createGoal(member(), { title: 'Group root' });
            const mid = await createGoal(member(), { title: 'Group mid', parentId: root.id });
            const init = await createInitiative(member(), { name: 'Group initiative', goalId: mid.id });
            const loose = await createInitiative(member(), { name: 'Already deleted', goalId: mid.id });
            await deleteInitiative(member(), loose.id);
            const linked = await project(init.id);
            const [item] = await items(projectId, ['OPEN'], mid.id);
            const del = await deleteGoal(member(), root.id);
            expect(del).toMatchObject({ goals: 2, initiatives: 1 });
            const rows = await prisma.goal.findMany({ where: { id: { in: [root.id, mid.id] } }, select: { deletionId: true } });
            expect(new Set(rows.map((r) => r.deletionId))).toEqual(new Set([del.deletionId]));
            // Links are kept while deleted; reads leave the rows out.
            expect((await getProject(member(), linked)).initiativeId).toBe(init.id);
            expect((await prisma.workItem.findUniqueOrThrow({ where: { id: item! } })).goalId).toBe(mid.id);
            expect((await listGoals(member())).goals.map((g) => g.id)).not.toContain(root.id);
            expect((await listGoals(member(), { deleted: 'true' })).goals.map((g) => g.id)).toEqual(expect.arrayContaining([root.id, mid.id]));
            expect(await reason(restoreGoal(member(), mid.id))).toBe('DELETED_WITH_PARENT');
            expect(await reason(restoreInitiative(member(), init.id))).toBe('DELETED_WITH_PARENT');
            // The initiative deleted on its own waits for its goal.
            expect(await reason(restoreInitiative(member(), loose.id))).toBe('PARENT_DELETED');
            expect((await restoreGoal(member(), root.id)).deletedAt).toBeNull();
            expect((await getGoal(member(), mid.id)).initiatives.map((x) => x.id)).toEqual([init.id]);
            expect((await restoreInitiative(member(), loose.id)).deletedAt).toBeNull();
        });

        it('a goal deleted before its parent restores only after it (PARENT_DELETED)', async () => {
            const top = await createGoal(member(), { title: 'Top' });
            const child = await createGoal(member(), { title: 'Deleted first', parentId: top.id });
            await deleteGoal(member(), child.id);
            await deleteGoal(member(), top.id);
            expect(await reason(restoreGoal(member(), child.id))).toBe('PARENT_DELETED');
            await restoreGoal(member(), top.id);
            expect((await restoreGoal(member(), child.id)).deletedAt).toBeNull();
        });

        it('lists by status, then due date, then title; filters by status, health and goal; an unknown value is refused', async () => {
            const s = await createGoal(member(), { title: 'zz started', status: 'STARTED' });
            const p = await createGoal(member(), { title: 'zz planned' });
            const ids = (await listGoals(member())).goals.map((g) => g.id);
            expect(ids.indexOf(s.id)).toBeLessThan(ids.indexOf(p.id));
            expect((await listGoals(member(), { status: 'STARTED' })).goals.every((g) => g.status === 'STARTED')).toBe(true);
            expect((await listGoals(member(), { health: 'none' })).goals.map((g) => g.id)).toContain(p.id);
            expect(await status(listGoals(member(), { status: 'ACTIVE' }))).toBe(400);
            expect(await status(listGoals(member(), { health: 'FINE' }))).toBe(400);
            const i = await createInitiative(member(), { name: 'Of p', goalId: p.id });
            expect((await listInitiatives(member(), { goalId: p.id })).initiatives.map((x) => x.id)).toEqual([i.id]);
        });
    });

    describe('the lead', () => {
        it("is a member of the module (a Viewer may lead, a Guest may not), cleared by the member's removal, audited", async () => {
            expect(await reason(createGoal(member(), { title: 'Led by a guest', leadUserId: users.guest }))).toBe('LEAD_NOT_MEMBER');
            expect(await reason(createGoal(member(), { title: 'Led by a stranger', leadUserId: users.ownerB }))).toBe('LEAD_NOT_MEMBER');
            const led = await createGoal(member(), { title: 'Led by a viewer', leadUserId: users.viewer });
            expect((await listGoals(member(), { leadUserId: users.viewer })).goals.map((g) => g.id)).toEqual([led.id]);
            const g = await createGoal(member(), { title: 'Led by lea', leadUserId: users.leaver });
            const i = await createInitiative(member(), { name: 'Led by lea', leadUserId: users.leaver });
            await deleteInitiative(member(), i.id);
            const membership = await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: A, userId: users.leaver } });
            await removeTenantMember(owner(), { membershipId: membership.id });
            const after = (await getGoal(member(), g.id)).goal;
            expect([after.leadUserId, after.version]).toEqual([null, g.version + 1]);
            expect((await prisma.initiative.findUniqueOrThrow({ where: { id: i.id } })).leadUserId).toBeNull();
            const entries = await prisma.auditLog.findMany({ where: { tenantId: A, entityId: { in: [g.id, i.id] }, action: { in: ['GOAL_UPDATED', 'INITIATIVE_UPDATED'] } } });
            expect(entries.map((e) => (e.metadataJson as { reason?: string }).reason)).toEqual(['member_removed', 'member_removed']);
        });
    });

    describe("a project's initiative", () => {
        it('is named by a versioned, audited write, refusing a deleted or archived one, and on create', async () => {
            const i = await createInitiative(member(), { name: 'Linked' });
            const p = await getProject(member(), projectId);
            const linked = await setProjectInitiative(member(), projectId, { initiativeId: i.id }, p.version);
            expect([linked.initiativeId, linked.version]).toEqual([i.id, p.version + 1]);
            expect(await reason(setProjectInitiative(member(), projectId, { initiativeId: null }, p.version))).toBe('VERSION_CONFLICT');
            const done = await createInitiative(member(), { name: 'Done initiative', status: 'COMPLETED' });
            await setInitiativeArchived(member(), done.id, true);
            expect(await reason(setProjectInitiative(member(), projectId, { initiativeId: done.id }))).toBe('INITIATIVE_ARCHIVED');
            const gone = await createInitiative(member(), { name: 'Gone initiative' });
            await deleteInitiative(member(), gone.id);
            expect(await reason(setProjectInitiative(member(), projectId, { initiativeId: gone.id }))).toBe('INITIATIVE_NOT_FOUND');
            const entry = await prisma.auditLog.findFirst({ where: { tenantId: A, entityId: projectId, action: 'PROJECT_UPDATED' }, orderBy: { createdAt: 'desc' } });
            expect(entry?.detailsJson).toMatchObject({ changedFields: ['initiativeId'] });
            expect((await getInitiative(member(), i.id)).projects.map((x) => x.id)).toContain(projectId);
            const made = await createProject(member(), { teamId, name: 'Born linked', keyPrefix: 'BLK', initiativeId: i.id });
            expect(made.initiativeId).toBe(i.id);
            expect(await reason(createProject(member(), { teamId, name: 'Born archived', keyPrefix: 'BAR', initiativeId: done.id }))).toBe('INITIATIVE_ARCHIVED');
        });

        it('naming one asks pm_goals.view; clearing one asks only the project key', async () => {
            const i = await createInitiative(member(), { name: 'Needs view' });
            const target = await project(i.id);
            const seeing = member();
            const blind = { ...seeing, appPermissions: { ...seeing.appPermissions, pm_goals: { view: false, manage: false } } };
            expect(await status(setProjectInitiative(blind, target, { initiativeId: i.id }))).toBe(403);
            expect(await status(createProject(blind, { teamId, name: 'Blind', keyPrefix: 'BLD', initiativeId: i.id }))).toBe(403);
            expect((await setProjectInitiative(blind, target, { initiativeId: null })).initiativeId).toBeNull();
            expect(await status(setProjectInitiative(viewer(), target, { initiativeId: null }))).toBe(403);
        });
    });

    describe('progress', () => {
        it('an initiative: archived projects count, deleted projects and items do not, cancelled items leave the scope', async () => {
            const ini = await createInitiative(owner(), { name: 'Counted' });
            const live = await project(ini.id);
            const archived = await project(ini.id);
            const gone = await project(ini.id);
            await items(live, ['OPEN', 'DONE', 'CANCELLED']);
            const [deletedItem] = await items(live, ['OPEN']);
            await deleteWorkItem(owner(), deletedItem!);
            await items(archived, ['DONE', 'STARTED']);
            await setProjectArchived(owner(), archived, true);
            await items(gone, ['OPEN', 'OPEN']);
            await deleteProject(owner(), gone);
            const read = await getInitiative(owner(), ini.id);
            expect(read.initiative.progress).toEqual({ scope: 4, done: 2, started: 1 });
            expect(read.projects.map((p) => [p.archived, p.progress.scope]).sort()).toEqual([[false, 2], [true, 2]]);
            expect((await listInitiatives(owner())).initiatives.find((i) => i.id === ini.id)?.progress).toEqual({ scope: 4, done: 2, started: 1 });
        });

        it("a goal: its subtree's initiatives' projects and the items naming it or a goal below, each item once", async () => {
            const root = await createGoal(owner(), { title: 'Root outcome' });
            const child = await createGoal(owner(), { title: 'Child outcome', parentId: root.id });
            const ini = await createInitiative(owner(), { name: 'Under the child', goalId: child.id });
            const onPath = await project(ini.id);
            const outside = await project();
            await items(onPath, ['OPEN', 'DONE']);
            // Names the root directly AND sits in a project on its path: counted once.
            await items(onPath, ['DONE'], root.id);
            // Names the child directly in a project off the path: counted.
            await items(outside, ['STARTED'], child.id);
            // Names nothing and sits off the path: not counted.
            await items(outside, ['OPEN']);
            const g = await getGoal(owner(), root.id);
            const all = { scope: 4, done: 2, started: 1 };
            expect(g.goal.progress).toEqual(all);
            expect(g.children.find((c) => c.id === child.id)?.progress).toEqual({ scope: 4, done: 2, started: 1 });
            expect([g.directItems, g.depth, g.childFits]).toEqual([1, 1, true]);
            expect((await listGoals(owner())).goals.find((x) => x.id === root.id)?.progress).toEqual(all);
            const grandchild = await createGoal(owner(), { title: 'Grandchild', parentId: child.id });
            const deepest = await getGoal(owner(), grandchild.id);
            expect([deepest.childFits, deepest.depth]).toEqual([false, 3]);
        });

        it('a deleted child goal and its initiatives count nothing, and a deleted row shows no progress', async () => {
            const root = await createGoal(owner(), { title: 'Pruned' });
            const child = await createGoal(owner(), { title: 'Pruned child', parentId: root.id });
            const ini = await createInitiative(owner(), { name: 'Pruned initiative', goalId: child.id });
            await items(await project(ini.id), ['OPEN']);
            expect((await getGoal(owner(), root.id)).goal.progress?.scope).toBe(1);
            await deleteGoal(owner(), child.id);
            expect((await getGoal(owner(), root.id)).goal.progress).toEqual({ scope: 0, done: 0, started: 0 });
            expect((await listGoals(owner(), { deleted: 'true' })).goals.find((x) => x.id === child.id)?.progress).toBeNull();
            expect((await listInitiatives(owner(), { deleted: 'true' })).initiatives.find((i) => i.id === ini.id)?.progress).toBeNull();
        });

        it('"late" is a passed due date with open items; an initiative\'s projects name their late milestones, an archived project\'s too', async () => {
            const ini = await createInitiative(owner(), { name: 'Late one', dueDate: k(-1) });
            const p = await project(ini.id, k(-2));
            await items(p, ['OPEN', 'DONE']);
            const m = await createMilestone(owner(), p, { name: 'Passed', dueDate: k(-3) });
            const [late] = await items(p, ['OPEN']);
            await prisma.workItem.update({ where: { id: late! }, data: { milestoneId: m.id } });
            const read = await getInitiative(owner(), ini.id);
            expect(read.initiative.late).toBe(true);
            expect(read.projects[0]).toMatchObject({ late: true, lateMilestones: 1 });
            await setProjectArchived(owner(), p, true);
            expect((await getInitiative(owner(), ini.id)).projects[0]).toMatchObject({ archived: true, lateMilestones: 1 });
            const done = await createInitiative(owner(), { name: 'Finished in time', dueDate: k(-1) });
            await items(await project(done.id), ['DONE']);
            expect((await getInitiative(owner(), done.id)).initiative.late).toBe(false);
            const a = await createGoal(owner(), { title: 'Late goal', dueDate: k(-1) });
            const b = await createGoal(owner(), { title: 'Under the late goal', parentId: a.id });
            await updateInitiative(owner(), ini.id, { goalId: b.id });
            expect((await getGoal(owner(), a.id)).goal.late).toBe(true);
            // The initiative's breadcrumb: its goal and the goal's ancestors, root first.
            expect((await getInitiative(owner(), ini.id)).goals.map((g) => g.title)).toEqual(['Late goal', 'Under the late goal']);
        });
    });

    describe('health', () => {
        it('a person sets and clears it, recorded on the row and audited with both values; the same value again is a new entry', async () => {
            const g = await createGoal(owner(), { title: 'Healthy', status: 'STARTED' });
            const set = await setGoalHealth(member(), g.id, 'COMPLETED');
            expect(set).toMatchObject({ health: 'COMPLETED', healthSetByUserId: users.member, status: 'STARTED' });
            await updateGoal(owner(), g.id, { status: 'COMPLETED' });
            const off = await setGoalHealth(owner(), g.id, 'OFF_TRACK');
            expect(off).toMatchObject({ health: 'OFF_TRACK', status: 'COMPLETED' });
            await setGoalHealth(owner(), g.id, 'OFF_TRACK', off.version);
            expect(await reason(setGoalHealth(owner(), g.id, 'AT_RISK', off.version))).toBe('VERSION_CONFLICT');
            await setGoalHealth(owner(), g.id, null);
            const history = (await getGoal(owner(), g.id)).healthHistory;
            expect(history.map((h) => [h.previous, h.health])).toEqual([
                ['OFF_TRACK', null],
                ['OFF_TRACK', 'OFF_TRACK'],
                ['COMPLETED', 'OFF_TRACK'],
                [null, 'COMPLETED'],
            ]);
            expect(history[3]!.setByUserId).toBe(users.member);
        });

        it('a Viewer, an API key and a job are refused, each refusal audited; archived is 409, deleted 404', async () => {
            const g = await createGoal(owner(), { title: 'Guarded', status: 'COMPLETED' });
            const ini = await createInitiative(owner(), { name: 'Guarded initiative' });
            expect(await status(setGoalHealth(viewer(), g.id, 'ON_TRACK'))).toBe(403);
            expect(await reason(setGoalHealth({ ...member(), apiKeyId: 'key-1' }, g.id, 'ON_TRACK'))).toBe('NOT_A_PERSON');
            expect(await reason(setGoalHealth({ ...member(), actorType: 'JOB' }, g.id, 'ON_TRACK'))).toBe('NOT_A_PERSON');
            expect(await reason(setInitiativeHealth({ ...member(), apiKeyId: 'key-1' }, ini.id, 'ON_TRACK'))).toBe('NOT_A_PERSON');
            expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'AUTHZ_DENIED', entityId: { in: [g.id, ini.id] } } })).toBe(4);
            expect((await getGoal(owner(), g.id)).goal.health).toBeNull();
            await setGoalArchived(owner(), g.id, true);
            expect(await reason(setGoalHealth(owner(), g.id, 'AT_RISK'))).toBe('ARCHIVED');
            expect((await setInitiativeHealth(member(), ini.id, 'OFF_TRACK')).health).toBe('OFF_TRACK');
            expect((await getInitiative(owner(), ini.id)).healthHistory.map((h) => h.health)).toEqual(['OFF_TRACK']);
            await deleteInitiative(owner(), ini.id);
            expect(await reason(setInitiativeHealth(owner(), ini.id, 'AT_RISK'))).toBe('INITIATIVE_NOT_FOUND');
        });
    });

    describe('who may do what', () => {
        it('a Viewer reads and writes nothing; a Guest reads nothing; without the module nothing answers', async () => {
            const g = await createGoal(owner(), { title: 'Keys' });
            expect((await listGoals(viewer())).goals.map((x) => x.id)).toContain(g.id);
            expect(await status(createGoal(viewer(), { title: 'no' }))).toBe(403);
            expect(await status(updateGoal(viewer(), g.id, { status: 'STARTED' }))).toBe(403);
            expect(await status(deleteGoal(viewer(), g.id))).toBe(403);
            expect(await status(createInitiative(viewer(), { name: 'no' }))).toBe(403);
            expect(await status(listGoals(guest()))).toBe(403);
            expect(await status(listInitiatives(guest()))).toBe(403);
            expect(await status(getGoal(guest(), g.id))).toBe(403);
            expect(await status(updateInitiative(guest(), 'x', { status: 'STARTED' }))).toBe(403);
        });
    });

    describe('what the pages read on the server', () => {
        const page = <T>(ctx: unknown, read: () => Promise<T>) => {
            mockCtx = ctx;
            return read();
        };

        it('gives the lists with the goals to choose from, and each reader the writes the usecases allow', async () => {
            const g = await createGoal(owner(), { title: 'Pages goal' });
            const shelved = await createGoal(owner(), { title: 'Pages shelved goal', status: 'COMPLETED' });
            await setGoalArchived(owner(), shelved.id, true);
            const ini = await createInitiative(owner(), { name: 'Pages initiative', goalId: g.id });

            const goals = await page(member(), () => goalsPageContext(A));
            expect(goals.goals.map((x) => x.id)).toContain(g.id);
            // An archived goal is neither listed by default nor offered as a choice.
            expect(goals.goals.map((x) => x.id)).not.toContain(shelved.id);
            expect(goals.goalOptions.map((x) => x.id)).toEqual((await listViewGoals(member())).goals.map((x) => x.id));
            expect(goals.goalOptions.map((x) => x.id)).not.toContain(shelved.id);
            expect(goals.affordances).toMatchObject({ view: true, manage: true, setHealth: true, linkProject: true });

            const initiatives = await page(viewer(), () => initiativesPageContext(A));
            expect(initiatives.initiatives.map((x) => x.id)).toContain(ini.id);
            expect(initiatives.affordances).toEqual({ view: true, manage: false, setHealth: false, linkProject: false, setItemGoal: false, createProject: false, roadmap: true });
        });

        it("gives a goal's page, and an initiative's page its projects, the projects to link and the settings link of an owner only", async () => {
            const g = await createGoal(owner(), { title: 'Pages parent' });
            const ini = await createInitiative(owner(), { name: 'Pages portfolio', goalId: g.id });
            const p = await project(ini.id);
            const archived = await project();
            await setProjectArchived(owner(), archived, true);

            const goal = await page(member(), () => goalPageContext(A, g.id));
            expect([goal.detail.goal.id, goal.detail.initiatives.map((x) => x.id)]).toEqual([g.id, [ini.id]]);

            const own = await page(owner(), () => initiativePageContext(A, ini.id));
            expect(own.detail.projects.map((x) => x.id)).toEqual([p]);
            expect(own.projects).toEqual(expect.arrayContaining([expect.objectContaining({ id: archived, archived: true })]));
            expect(own.teams).toContainEqual({ id: teamId, name: 'Core' });
            expect(own.settings).toBe(true);
            expect(own.affordances.createProject).toBe(true);
            const read = await page(viewer(), () => initiativePageContext(A, ini.id));
            expect([read.settings, read.affordances.createProject, read.affordances.linkProject]).toEqual([false, false, false]);
        });

        it('is a 404 for a Guest, an unknown or deleted record, and one of another workspace', async () => {
            const g = await createGoal(owner(), { title: 'Pages gone goal' });
            const ini = await createInitiative(owner(), { name: 'Pages gone initiative', goalId: g.id });
            const theirs = await createGoal(as('ownerB', 'OWNER', B), { title: 'Theirs' });
            const reads: Array<() => Promise<unknown>> = [() => roadmapPageContext(A), () => goalsPageContext(A), () => initiativesPageContext(A), () => goalPageContext(A, g.id), () => initiativePageContext(A, ini.id)];
            for (const read of reads) {
                await expect(page(guest(), read)).rejects.toThrow('NEXT_NOT_FOUND');
            }
            await deleteGoal(owner(), g.id);
            for (const id of [g.id, theirs.id, 'no-such-goal']) await expect(page(owner(), () => goalPageContext(A, id))).rejects.toThrow('NEXT_NOT_FOUND');
            for (const id of [ini.id, 'no-such-initiative']) await expect(page(owner(), () => initiativePageContext(A, id))).rejects.toThrow('NEXT_NOT_FOUND');
        });

        it('lists no goal to choose for a reader without `pm_goals.view`', async () => {
            expect(await status(listViewGoals(guest()))).toBe(403);
        });
    });

    describe('the purge', () => {
        it('purges past the window only, clears every link, counts it, and writes one counts-only entry', async () => {
            const g = await createGoal(owner(), { title: 'Purged goal' });
            const child = await createGoal(owner(), { title: 'Purged child', parentId: g.id });
            const kept = await createGoal(owner(), { title: 'Kept goal' });
            const init = await createInitiative(owner(), { name: 'Purged initiative', goalId: g.id });
            const p = await project(init.id);
            const [item] = await items(p, ['OPEN'], child.id);
            const before = await prisma.workItem.findUniqueOrThrow({ where: { id: item! } });
            await deleteGoal(owner(), g.id);
            expect(await purgeWorkspaceGoals(owner())).toEqual({ goals: 0, initiatives: 0, projectsUnlinked: 0, itemsUnlinked: 0 });
            const goals = (await prisma.goal.findMany({ where: { tenantId: A, deletedAt: { not: null } }, select: { id: true } })).map((x) => x.id);
            const initiatives = (await prisma.initiative.findMany({ where: { tenantId: A, deletedAt: { not: null } }, select: { id: true } })).map((x) => x.id);
            const expected = {
                goals: goals.length,
                initiatives: initiatives.length,
                projectsUnlinked: await prisma.project.count({ where: { tenantId: A, initiativeId: { in: initiatives } } }),
                itemsUnlinked: await prisma.workItem.count({ where: { tenantId: A, goalId: { in: goals } } }),
            };
            expect(goals).toEqual(expect.arrayContaining([g.id, child.id]));
            expect([expected.projectsUnlinked >= 1, expected.itemsUnlinked >= 1]).toEqual([true, true]);
            expect(await purgeWorkspaceGoals(owner(), new Date(Date.now() + (GOAL_PURGE_DAYS + 1) * DAY))).toEqual(expected);
            expect(await prisma.goal.count({ where: { tenantId: A, deletedAt: { not: null } } })).toBe(0);
            expect(await prisma.goal.count({ where: { id: kept.id } })).toBe(1);
            expect((await getProject(owner(), p)).initiativeId).toBeNull();
            const after = await prisma.workItem.findUniqueOrThrow({ where: { id: item! } });
            expect([after.goalId, after.version]).toEqual([null, before.version]);
            const entries = await prisma.auditLog.findMany({ where: { tenantId: A, action: 'GOALS_PURGED' } });
            expect(entries).toHaveLength(1);
            expect(entries[0]!.metadataJson).toMatchObject(expected);
            expect(JSON.stringify(entries)).not.toContain('Purged goal');
        });
    });

    it('the audit chain verifies', async () => {
        expect((await verifyAuditChain(A)).valid).toBe(true);
    });
});
