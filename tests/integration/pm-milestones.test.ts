/**
 * The PM module's milestones (Islestone module A7a), against a real database:
 *
 *   - what migration `20261219230000_pm_milestones` declares that Prisma
 *     cannot (the C collation of the order, the policies, the grants), read
 *     from the catalogue, and the item's composite key proved by behaviour:
 *     a milestone of another project is refused, and so is a plain delete of
 *     a milestone an item names;
 *   - the transition record watching an item's milestone;
 *   - the isolation the table carries: another workspace's rows, and a
 *     transaction whose context does not hold PM, see nothing;
 *   - the usecases the routes call: create, rename, re-date and reorder,
 *     progress and "late" derived on the read, an item's milestone (set,
 *     cleared, at create, refused for another project's), the list's
 *     milestone filter, a move to another project leaving the milestone,
 *     the delete taking every item off first, and who may do what.
 *
 * Islestone's `tests/integration/milestones.test.ts`, same licensor, on the
 * module's tables, keys and contexts.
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
import { runInPmReadContext } from '@/lib/pm/db-context';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { listWorkflowStates } from '@/app-layer/usecases/pm/workflow-state';
import { createWorkItem, deleteWorkItem, getWorkItem, listWorkItems, setWorkItemState } from '@/app-layer/usecases/pm/work-item';
import { moveWorkItemToProject } from '@/app-layer/usecases/pm/work-item-moves';
import { getPmWorkItemViewConfig } from '@/app-layer/usecases/pm/work-item-views';
import { cycleToday } from '@/app-layer/usecases/pm/cycle';
import {
    createMilestone,
    deleteMilestone,
    getMilestone,
    listMilestones,
    setWorkItemMilestone,
    updateMilestone,
    viewMilestonesInTx,
} from '@/app-layer/usecases/pm/milestone';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-ms-a-${SUITE}`;
const B = `pm-ms-b-${SUITE}`;
const ORG = `pm-ms-org-${SUITE}`;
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
const refusal = (p: Promise<unknown>) => p.then(() => 'written', (e: Error) => e.message);

/** A day `n` days from today, `YYYY-MM-DD`. */
const day = (n: number) => dayKey(addDays(cycleToday(), n));

describeFn('the PM milestones', () => {
    let teamId = '';
    let typeId = '';
    let projectId = '';
    let otherProjectId = '';
    let doneId = '';
    let cancelledId = '';

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const key of ['owner', 'viewer', 'ownerB']) {
            const email = `pm-ms-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
        }
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.owner, role: 'OWNER' } });
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.viewer, role: 'READER' } });
        await prisma.tenantMembership.create({ data: { tenantId: B, userId: users.ownerB, role: 'OWNER' } });
        const owner = as('owner', 'OWNER');
        teamId = (await createTeam(owner, { name: 'Core' })).id;
        typeId = (await listWorkItemTypes(owner))[0]!.id;
        projectId = (await createProject(owner, { teamId, name: 'Website', keyPrefix: 'WEB' })).id;
        otherProjectId = (await createProject(owner, { teamId, name: 'Mobile', keyPrefix: 'MOB' })).id;
        const states = await listWorkflowStates(owner, teamId);
        doneId = states.find((s) => s.category === 'DONE')!.id;
        cancelledId = states.find((s) => s.category === 'CANCELLED')!.id;
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
        await prisma.workItem.updateMany({ where: { tenantId: { in: [A, B] } }, data: { assigneeId: null, cycleId: null, milestoneId: null } });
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
        it('the table is in `pm`, forced, with the three canonical policies and the RESTRICTIVE module policy', async () => {
            const rows = await prisma.$queryRaw<Array<{ policyname: string; permissive: string }>>`
                SELECT policyname, permissive FROM pg_policies WHERE schemaname = 'pm' AND tablename = 'Milestone'`;
            expect(rows.map((r) => r.policyname).sort()).toEqual(['module_visibility', 'superuser_bypass', 'tenant_isolation', 'tenant_isolation_insert']);
            expect(rows.find((r) => r.policyname === 'module_visibility')?.permissive).toBe('RESTRICTIVE');
            const forced = await prisma.$queryRaw<Array<{ relname: string }>>`
                SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = 'pm' AND c.relrowsecurity AND c.relforcerowsecurity AND c.relname = 'Milestone'`;
            expect(forced).toEqual([{ relname: 'Milestone' }]);
        });

        it('app_user reads and writes milestones; the order compares in the C collation', async () => {
            const grants = await prisma.$queryRaw<Array<{ privilege_type: string }>>`
                SELECT privilege_type FROM information_schema.role_table_grants
                 WHERE table_schema = 'pm' AND grantee = 'app_user' AND table_name = 'Milestone'`;
            expect(grants.map((g) => g.privilege_type).sort()).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
            const collation = await prisma.$queryRaw<Array<{ collation_name: string | null }>>`
                SELECT collation_name FROM information_schema.columns
                 WHERE table_schema = 'pm' AND table_name = 'Milestone' AND column_name = 'sortKey'`;
            expect(collation).toEqual([{ collation_name: 'C' }]);
        });

        it("an item takes only its own project's milestone, and a named milestone is not deleted out from under it, whatever wrote them", async () => {
            const owner = as('owner', 'OWNER');
            const other = await createMilestone(owner, otherProjectId, { name: 'Elsewhere' });
            const item = await createWorkItem(owner, { projectId, typeId, title: 'Keyed' });
            expect(await refusal(prisma.workItem.update({ where: { id: item.id }, data: { milestoneId: other.id } }))).toMatch(/Foreign key|WorkItem_milestoneId/i);
            const own = await createMilestone(owner, projectId, { name: 'Keyed' });
            await prisma.workItem.update({ where: { id: item.id }, data: { milestoneId: own.id } });
            expect(await refusal(prisma.milestone.delete({ where: { id: own.id } }))).toMatch(/Foreign key|WorkItem_milestoneId/i);
            await prisma.workItem.update({ where: { id: item.id }, data: { milestoneId: null } });
            await prisma.milestone.deleteMany({ where: { id: { in: [own.id, other.id] } } });
        });
    });

    describe('the transition record', () => {
        it("records a change of an item's milestone", async () => {
            const owner = as('owner', 'OWNER');
            const m = await createMilestone(owner, projectId, { name: 'Recorded' });
            const item = await createWorkItem(owner, { projectId, typeId, title: 'Recorded' });
            await setWorkItemMilestone(owner, item.id, { milestoneId: m.id });
            // The same milestone again is no change and no row.
            await setWorkItemMilestone(owner, item.id, { milestoneId: m.id });
            await setWorkItemMilestone(owner, item.id, { milestoneId: null });
            const rows = await prisma.workItemTransition.findMany({ where: { tenantId: A, workItemId: item.id }, orderBy: [{ at: 'asc' }, { id: 'asc' }] });
            expect(rows.map((r) => r.milestoneId)).toEqual([null, m.id, null]);
            await deleteMilestone(owner, projectId, m.id);
        });
    });

    describe('isolation', () => {
        let bMilestone = '';

        beforeAll(async () => {
            const ownerB = as('ownerB', 'OWNER', B);
            const teamB = await createTeam(ownerB, { name: 'B team' });
            const projectB = await createProject(ownerB, { teamId: teamB.id, name: 'B', keyPrefix: 'BBB' });
            bMilestone = (await createMilestone(ownerB, projectB.id, { name: 'B milestone' })).id;
        });

        async function count(tenantId: string, heldModules: GrantedModuleId[]) {
            return runInTenantContext(as('owner', 'OWNER', tenantId, 'OWNER', heldModules), async (db) => {
                const rows = await db.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "pm"."Milestone" WHERE "tenantId" = $1`, B);
                return Number(rows[0]!.n);
            });
        }

        it("another workspace sees none of B's milestones, and a context without PM none of its own", async () => {
            expect(await count(A, ['PM'])).toBe(0);
            expect(await count(B, ['PM'])).toBe(1);
            expect(await count(B, ['CRM'])).toBe(0);
        });

        it("A's usecases do not find B's milestone", async () => {
            const owner = as('owner', 'OWNER');
            expect(await reason(getMilestone(owner, projectId, bMilestone))).toBe('404: Milestone not found');
            const item = await createWorkItem(owner, { projectId, typeId, title: 'Not B' });
            expect(await reason(setWorkItemMilestone(owner, item.id, { milestoneId: bMilestone }))).toBe('404: Milestone not found');
        });
    });

    describe('milestones', () => {
        it('create: a trimmed name unique in the project, an optional date, placed last', async () => {
            const owner = as('owner', 'OWNER');
            const first = await createMilestone(owner, projectId, { name: '  Beta\nlaunch ', dueDate: day(30) });
            expect(first).toMatchObject({ name: 'Beta launch', dueDate: day(30), progress: { scope: 0, done: 0 }, late: false });
            expect(await reason(createMilestone(owner, projectId, { name: 'Beta launch' }))).toBe('MILESTONE_NAME_TAKEN');
            // Another project may use the name.
            const elsewhere = await createMilestone(owner, otherProjectId, { name: 'Beta launch' });
            const second = await createMilestone(owner, projectId, { name: 'GA' });
            expect((await listMilestones(owner, projectId)).map((m) => m.name).slice(-2)).toEqual(['Beta launch', 'GA']);
            // Reorder: GA before Beta.
            await updateMilestone(owner, projectId, second.id, { position: { beforeId: first.id } });
            const names = (await listMilestones(owner, projectId)).map((m) => m.name);
            expect(names.indexOf('GA')).toBeLessThan(names.indexOf('Beta launch'));
            expect(await reason(updateMilestone(owner, projectId, second.id, { position: { afterId: second.id } }))).toBe('400: A milestone cannot be placed next to itself.');
            expect(await reason(updateMilestone(owner, projectId, second.id, { position: { afterId: elsewhere.id } }))).toBe('400: The position names a milestone that is not in this project.');
            // Rename and clear the date; a name another holds is refused.
            expect(await updateMilestone(owner, projectId, first.id, { name: 'Beta', dueDate: null })).toMatchObject({ name: 'Beta', dueDate: null });
            expect(await reason(updateMilestone(owner, projectId, first.id, { name: 'GA' }))).toBe('MILESTONE_NAME_TAKEN');
            // A milestone of another project is not this project's.
            expect(await reason(getMilestone(owner, projectId, elsewhere.id))).toBe('404: Milestone not found');
            for (const m of [first, second]) await deleteMilestone(owner, projectId, m.id);
            await deleteMilestone(owner, otherProjectId, elsewhere.id);
        });

        it('progress and "late" are derived: cancelled items leave the scope, a past date with open items is late', async () => {
            const owner = as('owner', 'OWNER');
            const m = await createMilestone(owner, projectId, { name: 'Overdue', dueDate: day(-1) });
            const open = await createWorkItem(owner, { projectId, typeId, title: 'Open', milestoneId: m.id });
            const done = await createWorkItem(owner, { projectId, typeId, title: 'Done', milestoneId: m.id });
            const cancelled = await createWorkItem(owner, { projectId, typeId, title: 'Cancelled', milestoneId: m.id });
            await setWorkItemState(owner, done.id, { stateId: doneId });
            await setWorkItemState(owner, cancelled.id, { stateId: cancelledId });
            expect(await getMilestone(owner, projectId, m.id)).toMatchObject({ progress: { scope: 2, done: 1 }, late: true });
            // A deleted item counts no longer; with nothing open the milestone is not late.
            await deleteWorkItem(owner, open.id);
            expect(await getMilestone(owner, projectId, m.id)).toMatchObject({ progress: { scope: 1, done: 1 }, late: false });
            await deleteMilestone(owner, projectId, m.id);
        });

        it("an item's milestone: its own project's only, at create too; the list filters by it; a move to another project leaves it", async () => {
            const owner = as('owner', 'OWNER');
            const m = await createMilestone(owner, projectId, { name: 'Filtered' });
            const other = await createMilestone(owner, otherProjectId, { name: 'Other' });
            expect(await reason(createWorkItem(owner, { projectId, typeId, title: 'Wrong', milestoneId: other.id }))).toBe('400: The milestone Other belongs to another project.');
            const aimed = await createWorkItem(owner, { projectId, typeId, title: 'Aimed', milestoneId: m.id });
            expect(aimed.milestoneId).toBe(m.id);
            const loose = await createWorkItem(owner, { projectId, typeId, title: 'Loose' });
            expect(await reason(setWorkItemMilestone(owner, loose.id, { milestoneId: other.id }))).toBe('400: The milestone Other belongs to another project.');
            // A stale version is refused; the item's version increases.
            expect(await reason(setWorkItemMilestone(owner, loose.id, { milestoneId: m.id }, loose.version + 5))).toBe('VERSION_CONFLICT');
            const set = await setWorkItemMilestone(owner, loose.id, { milestoneId: m.id }, loose.version);
            expect(set).toMatchObject({ milestoneId: m.id, version: loose.version + 1 });

            const inM = await listWorkItems(owner, { projectId, milestoneId: m.id });
            expect(inM.items.map((i) => i.id).sort()).toEqual([aimed.id, loose.id].sort());
            const none = await listWorkItems(owner, { projectId, milestoneId: 'none' });
            expect(none.items.every((i) => i.milestoneId === null)).toBe(true);
            const either = await listWorkItems(owner, { projectId, milestoneId: `none,${m.id}` });
            expect(either.items.length).toBe(inM.items.length + none.items.length);

            await moveWorkItemToProject(owner, aimed.id, { projectId: otherProjectId });
            expect((await getWorkItem(owner, aimed.id)).milestoneId).toBeNull();
            const viewed = await runInPmReadContext(owner, (db) => viewMilestonesInTx(db, owner, [projectId, otherProjectId]));
            expect(viewed.map((v) => v.name)).toEqual(expect.arrayContaining(['Filtered', 'Other']));
            expect(await runInPmReadContext(as('viewer', null), (db) => viewMilestonesInTx(db, as('viewer', null), [projectId]))).toEqual([]);
            // A7b: the view configuration carries them, for the pickers, the filter and the lanes.
            expect((await getPmWorkItemViewConfig(owner)).milestones.filter((v) => v.id === m.id)).toEqual([{ id: m.id, projectId, name: 'Filtered', dueDate: null }]);
            await deleteMilestone(owner, projectId, m.id);
            await deleteMilestone(owner, otherProjectId, other.id);
        });

        it('the delete takes every item off first, deleted ones too, each audited', async () => {
            const owner = as('owner', 'OWNER');
            const m = await createMilestone(owner, projectId, { name: 'Doomed' });
            const kept = await createWorkItem(owner, { projectId, typeId, title: 'Kept', milestoneId: m.id });
            const gone = await createWorkItem(owner, { projectId, typeId, title: 'Gone', milestoneId: m.id });
            await deleteWorkItem(owner, gone.id);
            expect(await deleteMilestone(owner, projectId, m.id)).toEqual({ deleted: true, clearedItems: 2 });
            const after = await getWorkItem(owner, kept.id);
            expect(after).toMatchObject({ milestoneId: null, version: kept.version + 1 });
            expect(await prisma.workItem.findUnique({ where: { id: gone.id }, select: { milestoneId: true } })).toEqual({ milestoneId: null });
            const audited = await prisma.auditLog.count({ where: { tenantId: A, action: 'WORK_ITEM_MILESTONE_CHANGED', entityId: { in: [kept.id, gone.id] } } });
            expect(audited).toBe(2);
            expect(await prisma.auditLog.count({ where: { tenantId: A, action: 'MILESTONE_DELETED', entityId: m.id } })).toBe(1);
            expect(await reason(getMilestone(owner, projectId, m.id))).toBe('404: Milestone not found');
        });

        it("who may: the module's Viewers read, Members and above change; an archived project's milestones are read-only", async () => {
            const owner = as('owner', 'OWNER');
            const viewer = as('viewer', 'VIEWER');
            const m = await createMilestone(owner, projectId, { name: 'Gated' });
            expect((await listMilestones(viewer, projectId)).some((x) => x.id === m.id)).toBe(true);
            expect(await reason(createMilestone(viewer, projectId, { name: 'Nope' }))).toBe('PM_PROJECTS_EDIT_REQUIRED');
            expect(await reason(deleteMilestone(viewer, projectId, m.id))).toBe('PM_PROJECTS_EDIT_REQUIRED');
            const item = await createWorkItem(owner, { projectId, typeId, title: 'Gated' });
            expect(await reason(setWorkItemMilestone(viewer, item.id, { milestoneId: m.id }))).toBe('PM_WORK_ITEMS_EDIT_REQUIRED');
            expect(await prisma.auditLog.count({ where: { tenantId: A, userId: users.viewer, action: 'AUTHZ_DENIED' } })).toBeGreaterThanOrEqual(3);
            expect(await reason(listMilestones(as('viewer', null), projectId))).toBe('PM_PROJECTS_VIEW_REQUIRED');
            // A member of the module changes them.
            expect(await updateMilestone(as('owner', 'MEMBER'), projectId, m.id, { dueDate: day(5) })).toMatchObject({ dueDate: day(5) });

            await setProjectArchived(owner, projectId, true);
            expect(await reason(createMilestone(owner, projectId, { name: 'Archived' }))).toBe('PROJECT_ARCHIVED');
            expect(await reason(updateMilestone(owner, projectId, m.id, { name: 'Archived' }))).toBe('PROJECT_ARCHIVED');
            expect((await listMilestones(owner, projectId)).some((x) => x.id === m.id)).toBe(true);
            await setProjectArchived(owner, projectId, false);
            await deleteMilestone(owner, projectId, m.id);
        });
    });
});
