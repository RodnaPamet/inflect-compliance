/**
 * The PM module's work core (Islestone; module map, A1): what migration
 * `20261218210000_pm_work_core` declares that Prisma cannot, read from the
 * catalogue and proved by behaviour, and the isolation every table carries:
 * another workspace's rows, and a transaction whose context does not hold PM,
 * see and write nothing.
 *
 * Rows are planted with the owning test client (it bypasses row-level
 * security); every assertion about isolation reads and writes through
 * `runInTenantContext`, which runs as `app_user`.
 */
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { DB_AVAILABLE } from './db-helper';
import { runInTenantContext } from '@/lib/db-context';
import { hashForLookup } from '@/lib/security/encryption';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { MEMBER_REMOVAL_HOOKS } from '@/app-layer/usecases/member-removal-hooks';
import { pmMemberRemovalHook } from '@/app-layer/usecases/pm/member-removal';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-core-a-${SUITE}`;
const B = `pm-core-b-${SUITE}`;
const users: Record<string, string> = {};

/** The fourteen tables of the work core, all in `pm`. */
const TABLES = [
    'Team',
    'WorkflowState',
    'Project',
    'ProjectKeyPrefix',
    'ProjectKeySequence',
    'WorkItemType',
    'WorkItem',
    'WorkItemKeyAlias',
    'WorkItemRelation',
    'Label',
    'WorkItemLabel',
    'PmComment',
    'WorkItemWatcher',
    'WorkItemLink',
];

/** One workspace's planted rows. */
interface Planted {
    teamId: string;
    stateId: string;
    projectId: string;
    typeId: string;
    itemId: string;
    item2Id: string;
    labelId: string;
}
const planted: Record<string, Planted> = {};

const refusal = (p: Promise<unknown>) => p.then(() => 'written', (e: Error) => e.message);

function ctxOf(tenantId: string, heldModules: GrantedModuleId[] = ['PM']) {
    return makeRequestContext('OWNER', { tenantId, tenantSlug: tenantId, userId: users[tenantId], heldModules });
}

async function plant(tenantId: string): Promise<Planted> {
    const email = `pm-core-${tenantId}@example.com`;
    users[tenantId] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
    await prisma.tenant.create({ data: { id: tenantId, name: tenantId, slug: tenantId } });
    await prisma.tenantMembership.create({ data: { tenantId, userId: users[tenantId], role: 'OWNER' } });
    const team = await prisma.team.create({ data: { tenantId, name: 'Core' } });
    const state = await prisma.workflowState.create({ data: { tenantId, teamId: team.id, name: 'Todo', category: 'UNSTARTED', sortKey: 'a0', isDefault: true } });
    const project = await prisma.project.create({ data: { tenantId, teamId: team.id, name: 'Core', keyPrefix: 'CORE' } });
    await prisma.projectKeyPrefix.create({ data: { tenantId, prefix: 'CORE', projectId: project.id } });
    await prisma.projectKeySequence.create({ data: { tenantId, projectId: project.id, lastValue: 2 } });
    const type = await prisma.workItemType.create({ data: { tenantId, name: 'Task', sortKey: 'a0' } });
    const base = { tenantId, teamId: team.id, projectId: project.id, typeId: type.id, stateId: state.id, stateCategory: 'UNSTARTED' as const, createdByUserId: users[tenantId] };
    const item = await prisma.workItem.create({ data: { ...base, number: 1, title: 'One', sortKey: 'a0', assigneeId: users[tenantId] } });
    const item2 = await prisma.workItem.create({ data: { ...base, number: 2, title: 'Two', sortKey: 'a1', parentId: item.id } });
    await prisma.workItemKeyAlias.create({ data: { tenantId, projectId: project.id, number: 9, workItemId: item.id } });
    await prisma.workItemRelation.create({ data: { tenantId, type: 'BLOCKS', fromId: item.id, toId: item2.id, createdByUserId: users[tenantId] } });
    const label = await prisma.label.create({ data: { tenantId, name: 'Bug', sortKey: 'a0' } });
    await prisma.workItemLabel.create({ data: { tenantId, workItemId: item.id, labelId: label.id } });
    await prisma.pmComment.create({ data: { tenantId, workItemId: item.id, authorUserId: users[tenantId], body: 'x', bodyJson: '{}' } });
    await prisma.workItemWatcher.create({ data: { tenantId, workItemId: item.id, userId: users[tenantId] } });
    await prisma.workItemLink.create({ data: { tenantId, workItemId: item.id, type: 'URL', location: 'https://example.com', createdByUserId: users[tenantId] } });
    return { teamId: team.id, stateId: state.id, projectId: project.id, typeId: type.id, itemId: item.id, item2Id: item2.id, labelId: label.id };
}

/** How many rows of each table a transaction sees. */
async function visibleCounts(tenantId: string, heldModules: GrantedModuleId[]): Promise<Record<string, number>> {
    return runInTenantContext(ctxOf(tenantId, heldModules), async (db) => {
        const out: Record<string, number> = {};
        for (const t of TABLES) {
            // guardrail-allow: n+1 — one count per table of a fixed list, in a test.
            const rows = await db.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "pm"."${t}"`);
            out[t] = Number(rows[0]!.n);
        }
        return out;
    });
}

describeFn('the PM work core', () => {
    beforeAll(async () => {
        planted[A] = await plant(A);
        planted[B] = await plant(B);
    });

    afterAll(async () => {
        await deleteAuditRowsForTenants(prisma, [A, B]);
        // A soft-deleted workspace's last owner may go (the last-owner trigger's exemption).
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
        // The assignee key is RESTRICT: clear it before the membership goes, as the removal hook does.
        await prisma.workItem.updateMany({ where: { tenantId: { in: [A, B] } }, data: { assigneeId: null } });
        // The bells the writes above rang (A12b).
        await prisma.notification.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    describe('isolation', () => {
        it('a workspace that holds PM sees its own rows of every table, and only those', async () => {
            const counts = await visibleCounts(A, ['PM']);
            for (const t of TABLES) expect({ t, n: counts[t] }).toEqual({ t, n: t === 'WorkItem' ? 2 : 1 });
        });

        it('a transaction whose context does not hold PM sees no row of any table', async () => {
            const counts = await visibleCounts(A, ['CRM']);
            for (const t of TABLES) expect({ t, n: counts[t] }).toEqual({ t, n: 0 });
        });

        it("a write into another workspace, or without PM, is refused", async () => {
            const p = planted[B]!;
            expect(
                await refusal(runInTenantContext(ctxOf(A), (db) => db.label.create({ data: { tenantId: B, name: 'Leak', sortKey: 'a1' } }))),
            ).toMatch(/row-level security|violates/i);
            expect(
                await refusal(runInTenantContext(ctxOf(B, []), (db) => db.label.create({ data: { tenantId: B, name: 'NoModule', sortKey: 'a1' } }))),
            ).toMatch(/row-level security|violates/i);
            // B, holding PM, may.
            await runInTenantContext(ctxOf(B), (db) => db.label.create({ data: { tenantId: B, teamId: p.teamId, name: 'Fine', sortKey: 'a1' } }));
        });

        it("a child cannot name another workspace's parent (the composite keys)", async () => {
            const a = planted[A]!;
            const b = planted[B]!;
            expect(await refusal(prisma.workItemLabel.create({ data: { tenantId: B, workItemId: b.itemId, labelId: a.labelId } }))).toMatch(/foreign key/i);
            expect(await refusal(prisma.workItemRelation.create({ data: { tenantId: A, type: 'RELATES', fromId: a.itemId < b.itemId ? a.itemId : b.itemId, toId: a.itemId < b.itemId ? b.itemId : a.itemId, createdByUserId: users[A] } }))).toMatch(/foreign key/i);
        });
    });

    describe('what the migration declares', () => {
        it('every table is in `pm`, with the three canonical policies and the RESTRICTIVE module policy', async () => {
            const rows = await prisma.$queryRaw<Array<{ tablename: string; policyname: string; permissive: string }>>`
                SELECT tablename, policyname, permissive FROM pg_policies WHERE schemaname = 'pm' AND tablename = ANY(${TABLES})`;
            for (const t of TABLES) {
                const names = rows.filter((r) => r.tablename === t).map((r) => r.policyname).sort();
                expect({ t, names }).toEqual({ t, names: ['module_visibility', 'superuser_bypass', 'tenant_isolation', 'tenant_isolation_insert'] });
                expect({ t, restrictive: rows.find((r) => r.tablename === t && r.policyname === 'module_visibility')?.permissive }).toEqual({ t, restrictive: 'RESTRICTIVE' });
            }
            const forced = await prisma.$queryRaw<Array<{ relname: string }>>`
                SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = 'pm' AND c.relrowsecurity AND c.relforcerowsecurity AND c.relname = ANY(${TABLES})`;
            expect(forced.map((r) => r.relname).sort()).toEqual([...TABLES].sort());
        });

        it('every sortKey is COLLATE "C"', async () => {
            const rows = await prisma.$queryRaw<Array<{ table_name: string; collation_name: string | null }>>`
                SELECT table_name, collation_name FROM information_schema.columns
                 WHERE table_schema = 'pm' AND column_name = 'sortKey' AND table_name = ANY(${TABLES})`;
            expect(rows.map((r) => `${r.table_name}:${r.collation_name}`).sort()).toEqual(['Label:C', 'WorkItem:C', 'WorkItemType:C', 'WorkflowState:C']);
        });

        it('the parent link is deferred to the commit', async () => {
            const rows = await prisma.$queryRaw<Array<{ condeferrable: boolean; condeferred: boolean }>>`
                SELECT condeferrable, condeferred FROM pg_constraint WHERE conname = 'WorkItem_parentId_projectId_tenantId_fkey'`;
            expect(rows).toEqual([{ condeferrable: true, condeferred: true }]);
            // A sub-item and its parent move project in one transaction.
            const a = planted[A]!;
            const other = await prisma.project.create({ data: { tenantId: A, teamId: a.teamId, name: 'Other', keyPrefix: 'OTH' } });
            await prisma.$transaction([
                prisma.workItem.update({ where: { id: a.item2Id }, data: { projectId: other.id, number: 2 } }),
                prisma.workItem.update({ where: { id: a.itemId }, data: { projectId: other.id, number: 1 } }),
            ]);
            await prisma.$transaction([
                prisma.workItem.update({ where: { id: a.item2Id }, data: { projectId: a.projectId } }),
                prisma.workItem.update({ where: { id: a.itemId }, data: { projectId: a.projectId } }),
            ]);
            await prisma.project.delete({ where: { id: other.id } });
        });

        it('a relation never joins an item to itself, RELATES is ordered, and an item duplicates one item', async () => {
            const a = planted[A]!;
            const [lo, hi] = [a.itemId, a.item2Id].sort();
            expect(await refusal(prisma.workItemRelation.create({ data: { tenantId: A, type: 'BLOCKS', fromId: a.itemId, toId: a.itemId, createdByUserId: users[A] } }))).toMatch(/WorkItemRelation_not_self/);
            expect(await refusal(prisma.workItemRelation.create({ data: { tenantId: A, type: 'RELATES', fromId: hi!, toId: lo!, createdByUserId: users[A] } }))).toMatch(/WorkItemRelation_relates_ordered/);
            await prisma.workItemRelation.create({ data: { tenantId: A, type: 'DUPLICATES', fromId: a.item2Id, toId: a.itemId, createdByUserId: users[A] } });
            const third = await prisma.workItem.create({ data: { tenantId: A, teamId: a.teamId, projectId: a.projectId, typeId: a.typeId, stateId: a.stateId, stateCategory: 'UNSTARTED', createdByUserId: users[A], number: 3, title: 'Three', sortKey: 'a2' } });
            expect(await refusal(prisma.workItemRelation.create({ data: { tenantId: A, type: 'DUPLICATES', fromId: a.item2Id, toId: third.id, createdByUserId: users[A] } }))).toMatch(/WorkItemRelation_one_duplicate_target|Unique constraint/);
            await prisma.workItemRelation.deleteMany({ where: { tenantId: A, type: 'DUPLICATES' } });
            await prisma.workItem.delete({ where: { id: third.id } });
        });

        it('a team has one default state, a workspace label one name, an item a positive number', async () => {
            const a = planted[A]!;
            expect(await refusal(prisma.workflowState.create({ data: { tenantId: A, teamId: a.teamId, name: 'Also default', category: 'BACKLOG', sortKey: 'b0', isDefault: true } }))).toMatch(/WorkflowState_one_default_per_team|Unique constraint/);
            expect(await refusal(prisma.label.create({ data: { tenantId: A, name: 'Bug', sortKey: 'b0' } }))).toMatch(/Label_workspace_name_key|Unique constraint/);
            expect(await refusal(prisma.workItem.create({ data: { tenantId: A, teamId: a.teamId, projectId: a.projectId, typeId: a.typeId, stateId: a.stateId, stateCategory: 'UNSTARTED', createdByUserId: users[A], number: 0, title: 'Zero', sortKey: 'a9' } }))).toMatch(/WorkItem_number_positive/);
        });

        it("a state's category never changes, and an item's category is its state's", async () => {
            const a = planted[A]!;
            expect(await refusal(prisma.workflowState.update({ where: { id: a.stateId }, data: { category: 'DONE' } }))).toMatch(/WORKFLOW_STATE_CATEGORY_IMMUTABLE/);
            expect(await refusal(prisma.workItem.update({ where: { id: a.itemId }, data: { stateCategory: 'DONE' } }))).toMatch(/foreign key/i);
        });

        it('key bookkeeping takes no DELETE from app_user; the other tables do', async () => {
            const rows = await prisma.$queryRaw<Array<{ table_name: string }>>`
                SELECT table_name FROM information_schema.role_table_grants
                 WHERE table_schema = 'pm' AND grantee = 'app_user' AND privilege_type = 'DELETE' AND table_name = ANY(${TABLES})`;
            const deletable = rows.map((r) => r.table_name).sort();
            expect(deletable).toEqual(TABLES.filter((t) => !['ProjectKeyPrefix', 'ProjectKeySequence', 'WorkItemKeyAlias'].includes(t)).sort());
        });

        it("the assignee names a member of the item's own workspace", async () => {
            const a = planted[A]!;
            expect(await refusal(prisma.workItem.update({ where: { id: a.itemId }, data: { assigneeId: users[B] } }))).toMatch(/foreign key/i);
        });
    });

    describe("a member's removal (the PM hook)", () => {
        /** A second member of `tenantId`, assigned the workspace's second item. */
        async function assignedMember(tenantId: string, key: string) {
            const email = `pm-core-${key}-${tenantId}@example.com`;
            const userId = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
            users[`${tenantId}:${key}`] = userId;
            const membership = await prisma.tenantMembership.create({ data: { tenantId, userId, role: 'EDITOR' } });
            await prisma.workItem.update({ where: { id: planted[tenantId]!.item2Id }, data: { assigneeId: userId } });
            return { userId, membershipId: membership.id };
        }

        it("is PM's registered hook", () => {
            expect(MEMBER_REMOVAL_HOOKS.PM).toBe(pmMemberRemovalHook);
        });

        it("unassigns the member's items, each version increased, and removes the member", async () => {
            const { userId, membershipId } = await assignedMember(A, 'leaver');
            const before = await prisma.workItem.findUniqueOrThrow({ where: { id: planted[A]!.item2Id } });
            await removeTenantMember(ctxOf(A), { membershipId });
            const after = await prisma.workItem.findUniqueOrThrow({ where: { id: planted[A]!.item2Id } });
            expect(after.assigneeId).toBeNull();
            expect(after.version).toBe(before.version + 1);
            expect(await prisma.tenantMembership.count({ where: { id: membershipId } })).toBe(0);
            // The owner's own item is untouched.
            expect((await prisma.workItem.findUniqueOrThrow({ where: { id: planted[A]!.itemId } })).assigneeId).toBe(users[A]);
            const entries = await prisma.auditLog.findMany({ where: { tenantId: A, action: 'WORK_ITEMS_UNASSIGNED_ON_MEMBER_REMOVAL', entityId: membershipId } });
            expect(entries).toHaveLength(1);
            expect(JSON.stringify(entries[0]!.metadataJson)).toContain(userId);
        });

        it('reaches the rows when the remover does not hold PM, and leaves the setting as it was', async () => {
            const { membershipId } = await assignedMember(B, 'leaver');
            await removeTenantMember(ctxOf(B, []), { membershipId });
            expect((await prisma.workItem.findUniqueOrThrow({ where: { id: planted[B]!.item2Id } })).assigneeId).toBeNull();
            expect(await prisma.tenantMembership.count({ where: { id: membershipId } })).toBe(0);
            // The hook's widening ends with its own statements.
            expect((await visibleCounts(B, [])).WorkItem).toBe(0);
        });
    });
});
