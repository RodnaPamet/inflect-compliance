/**
 * The PM module's repeats (Islestone module A7d), against a real database:
 *
 *   - what migration `20261219260000_pm_repeats` declares that Prisma cannot
 *     (the CHECKs, the occurrence unique, the rule link's
 *     ON DELETE SET NULL ("recurrenceId"), the policies, the grants), read
 *     from the catalogue;
 *   - the isolation the table carries: another workspace's rows, and a
 *     transaction whose context does not hold PM, see nothing;
 *   - setting a repeat: a due date needed, the keys, the owner, the next date;
 *   - the job: a copy as the owner (never the system user) through the
 *     create path, what it takes from the source as it is then, nothing twice
 *     on a re-run, only the latest missed occurrence after an outage;
 *   - holds: the owner gone or without the key, the source deleted, the
 *     project or the item's type archived, the end reached; each written as
 *     the system user, naming the owner; resuming makes the caller the owner;
 *   - stopping keeps the items;
 *   - the purge of a deleted workspace, whose item and repeat reference each
 *     other, takes them and everything the item names.
 *
 * Islestone's `tests/integration/repeats.test.ts`, same licensor, on the
 * module's tables, keys and contexts.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { markFromOutside } from '../helpers/pm-from-outside-backfill';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { DB_AVAILABLE } from './db-helper';
import { runInTenantContext } from '@/lib/db-context';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { addDays, dayKey } from '@/app-layer/domain/pm/cycle';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { createWorkItemType, listWorkItemTypes, updateWorkItemType } from '@/app-layer/usecases/pm/work-item-type';
import { createLabel } from '@/app-layer/usecases/pm/label';
import { createWorkItem, deleteWorkItem, getWorkItem, listSubItems, listWorkItems, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { createCycle, cycleToday } from '@/app-layer/usecases/pm/cycle';
import { createMilestone } from '@/app-layer/usecases/pm/milestone';
import { getWorkItemSeries, removeWorkItemRecurrence, setWorkItemRecurrence } from '@/app-layer/usecases/pm/recurrence';
import { runWorkspaceRecurrences } from '@/app-layer/usecases/pm/recurrence-run';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { purgeSoftDeletedTenants } from '@/app-layer/usecases/tenant-purge';
import { runPmWorkItemRecurrence } from '@/lib/modules/pm/jobs';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-rep-a-${SUITE}`;
const B = `pm-rep-b-${SUITE}`;
const ORG = `pm-rep-org-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
const RULE = { frequency: 'DAILY' as const, interval: 1, weekdays: [], leadDays: 0 };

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

describeFn('the PM repeats', () => {
    let today: Date;
    const k = (n: number) => dayKey(addDays(today, n));
    let teamId = '';
    let typeId = '';
    let projectId = '';
    let labelId = '';

    const sys = () => buildTenantSystemJobContext({ tenantId: A, job: 'pm-work-item-recurrence' });
    const run = async (n: number) => runWorkspaceRecurrences(await sys(), addDays(today, n));
    const copiesOf = (recurrenceId: string) =>
        prisma.workItem.findMany({
            where: { tenantId: A, recurrenceId },
            orderBy: { occurrenceOn: 'asc' },
            select: { id: true, occurrenceOn: true, dueDate: true, createdByUserId: true, title: true },
        });
    const item = (title: string, dueIn: number | null, extra: Record<string, unknown> = {}) =>
        createWorkItem(as('member', 'MEMBER'), { projectId, typeId, title, dueDate: dueIn === null ? null : k(dueIn), ...extra });

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        today = cycleToday();
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const key of ['owner', 'viewer', 'member', 'other', 'leaver', 'ownerB']) {
            const email = `pm-rep-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
        }
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.owner, role: 'OWNER' } });
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.viewer, role: 'READER' } });
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.member, role: 'EDITOR' } });
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.other, role: 'EDITOR' } });
        await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.leaver, role: 'EDITOR' } });
        await prisma.tenantMembership.create({ data: { tenantId: B, userId: users.ownerB, role: 'OWNER' } });
        const owner = as('owner', 'OWNER');
        teamId = (await createTeam(owner, { name: 'Core' })).id;
        typeId = (await listWorkItemTypes(owner))[0]!.id;
        projectId = (await createProject(owner, { teamId, name: 'Repeats', keyPrefix: 'REP' })).id;
        labelId = (await createLabel(owner, { name: `Weekly ${SUITE}` })).id;
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
        await prisma.workItem.updateMany({ where: { tenantId: { in: [A, B] } }, data: { assigneeId: null } });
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
        it('WorkItemRecurrence is in `pm`, forced, with the canonical policies and the RESTRICTIVE module policy', async () => {
            const rows = await prisma.$queryRaw<Array<{ policyname: string; permissive: string }>>`
                SELECT policyname, permissive FROM pg_policies WHERE schemaname = 'pm' AND tablename = 'WorkItemRecurrence'`;
            expect(rows.map((r) => r.policyname).sort()).toEqual(['module_visibility', 'superuser_bypass', 'tenant_isolation', 'tenant_isolation_insert']);
            expect(rows.find((r) => r.policyname === 'module_visibility')?.permissive).toBe('RESTRICTIVE');
            const forced = await prisma.$queryRaw<Array<{ relname: string }>>`
                SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = 'pm' AND c.relrowsecurity AND c.relforcerowsecurity AND c.relname = 'WorkItemRecurrence'`;
            expect(forced).toEqual([{ relname: 'WorkItemRecurrence' }]);
            const grants = await prisma.$queryRaw<Array<{ privilege_type: string }>>`
                SELECT privilege_type FROM information_schema.role_table_grants
                 WHERE table_schema = 'pm' AND grantee = 'app_user' AND table_name = 'WorkItemRecurrence'`;
            expect(grants.map((g) => g.privilege_type).sort()).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
        });

        it('the CHECKs, the occurrence unique and the rule link that nulls only "recurrenceId"', async () => {
            const checks = await prisma.$queryRaw<Array<{ conname: string }>>`
                SELECT conname FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
                 WHERE n.nspname = 'pm' AND contype = 'c' AND (conname LIKE 'WorkItemRecurrence_%' OR conname = 'WorkItem_occurrence_has_date')`;
            expect(checks.map((c) => c.conname).sort()).toEqual([
                'WorkItemRecurrence_ends_after_first',
                'WorkItemRecurrence_held_has_reason',
                'WorkItemRecurrence_interval_range',
                'WorkItemRecurrence_lead_days_range',
                'WorkItemRecurrence_max_occurrences_range',
                'WorkItemRecurrence_weekdays_valid',
                'WorkItem_occurrence_has_date',
            ]);
            const unique = await prisma.$queryRaw<Array<{ indexdef: string }>>`
                SELECT indexdef FROM pg_indexes WHERE schemaname = 'pm' AND indexname = 'WorkItem_recurrence_occurrence_key'`;
            expect(unique[0]?.indexdef).toMatch(/UNIQUE INDEX .*\("recurrenceId", "occurrenceOn"\) WHERE \("recurrenceId" IS NOT NULL\)/);
            const fk = await prisma.$queryRaw<Array<{ def: string }>>`
                SELECT pg_get_constraintdef(c.oid) AS def FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
                 WHERE n.nspname = 'pm' AND c.conname = 'WorkItem_recurrenceId_tenantId_fkey'`;
            expect(fk[0]?.def).toMatch(/ON DELETE SET NULL \("recurrenceId"\)/);

            const src = await item(`Checks ${SUITE}`, 2);
            const rule = await setWorkItemRecurrence(as('member', 'MEMBER'), src.id, { ...RULE });
            for (const [data, name] of [
                [{ interval: 0 }, 'interval_range'],
                [{ leadDays: 31 }, 'lead_days_range'],
                [{ maxOccurrences: 1 }, 'max_occurrences_range'],
                [{ weekdays: [1] }, 'weekdays_valid'],
                [{ heldAt: new Date() }, 'held_has_reason'],
                [{ endsOn: addDays(today, 1) }, 'ends_after_first'],
            ] as Array<[Record<string, unknown>, string]>) {
                expect(await refusal(prisma.workItemRecurrence.update({ where: { id: rule.id }, data }))).toContain(name);
            }
            expect(await refusal(prisma.workItem.update({ where: { id: src.id }, data: { recurrenceId: rule.id } }))).toMatch(/occurrence_has_date/);
            await removeWorkItemRecurrence(as('member', 'MEMBER'), src.id);
        });
    });

    describe('isolation', () => {
        beforeAll(async () => {
            const ownerB = as('ownerB', 'OWNER', B);
            const teamB = await createTeam(ownerB, { name: 'B team' });
            const projectB = await createProject(ownerB, { teamId: teamB.id, name: 'B', keyPrefix: 'BRP' });
            const types = await listWorkItemTypes(ownerB);
            const b = await createWorkItem(ownerB, { projectId: projectB.id, typeId: types[0]!.id, title: 'B', dueDate: k(3) });
            await setWorkItemRecurrence(ownerB, b.id, { ...RULE });
        });

        async function count(tenantId: string, heldModules: GrantedModuleId[]) {
            return runInTenantContext(as('owner', 'OWNER', tenantId, 'OWNER', heldModules), async (db) => {
                const rows = await db.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "pm"."WorkItemRecurrence" WHERE "tenantId" = $1`, B);
                return Number(rows[0]!.n);
            });
        }

        it("another workspace sees none of B's repeats, and a context without PM none of its own", async () => {
            expect(await count(A, ['PM'])).toBe(0);
            expect(await count(B, [])).toBe(0);
            expect(await count(B, ['PM'])).toBe(1);
        });
    });

    describe('setting a repeat', () => {
        it('needs a due date, the create and edit keys, an end after the first date; stamps the next date and the owner; audited', async () => {
            const member = as('member', 'MEMBER');
            const undated = await item(`Undated ${SUITE}`, null);
            expect(await reason(setWorkItemRecurrence(member, undated.id, { ...RULE }))).toBe('RECURRENCE_NEEDS_DUE_DATE');
            const src = await item(`Daily ${SUITE}`, 1);
            expect(await reason(setWorkItemRecurrence(as('viewer', 'VIEWER', A, 'READER'), src.id, { ...RULE }))).toBe('PM_WORK_ITEMS_CREATE_REQUIRED');
            expect(await refusal(setWorkItemRecurrence(member, src.id, { ...RULE, endsOn: k(1) }))).toMatch(/ends after/);
            const rule = await setWorkItemRecurrence(member, src.id, { ...RULE });
            // The item itself is occurrence 1 (tomorrow); the next one is the day after.
            expect(rule).toMatchObject({ firstOn: k(1), nextOccurrenceOn: k(2), ownerUserId: users.member, heldAt: null, occurrenceCount: 0 });
            const series = await getWorkItemSeries(member, src.id);
            expect(series).toMatchObject({ rule: { id: rule.id }, occurrenceOf: null, viewer: { set: true, stop: true } });
            expect((await getWorkItemSeries(as('viewer', 'VIEWER', A, 'READER'), src.id)).viewer).toEqual({ set: false, stop: false });
            const entries = await prisma.auditLog.findMany({ where: { tenantId: A, entityId: rule.id, action: { startsWith: 'RECURRENCE_' } } });
            expect(entries.map((e) => [e.action, e.userId])).toEqual([['RECURRENCE_SET', users.member]]);
            // The list's rows carry the series mark.
            const row = (await listWorkItems(member, { projectId })).items.find((r) => r.id === src.id);
            expect(row).toMatchObject({ repeats: true, recurrenceId: null, occurrenceOn: null });
            await removeWorkItemRecurrence(member, src.id);
        });
    });

    describe('the job', () => {
        it('makes the copy as the owner through the create path, from the source as it is then, once, and only the latest after an outage', async () => {
            const member = as('member', 'MEMBER');
            const src = await item(`Standup ${SUITE}`, 1, { labelIds: [labelId], priority: 'HIGH', startDate: k(0) });
            await createWorkItem(member, { projectId, typeId, title: 'Prepare', parentId: src.id });
            const rule = await setWorkItemRecurrence(member, src.id, { ...RULE });
            expect((await run(1)).created).toBe(0);
            const first = await run(2);
            expect(first).toMatchObject({ rules: 1, created: 1, held: 0 });
            const [copy] = await copiesOf(rule.id);
            expect(copy).toMatchObject({ createdByUserId: users.member, title: `Standup ${SUITE}` });
            expect(dayKey(copy!.occurrenceOn!)).toBe(k(2));
            expect(dayKey(copy!.dueDate!)).toBe(k(2));
            const detail = await getWorkItem(member, copy!.id);
            expect(detail).toMatchObject({ priority: 'HIGH', labelIds: [labelId], startDate: k(1), recurrenceId: rule.id, occurrenceOn: k(2), repeats: false });
            expect((await listSubItems(member, copy!.id)).items.map((s) => s.title)).toEqual(['Prepare']);
            const created = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: A, entityId: copy!.id, action: 'WORK_ITEM_CREATED' } });
            expect(created.userId).toBe(users.member);
            expect((await getWorkItemSeries(member, copy!.id)).occurrenceOf).toEqual({ id: src.id, key: src.key, occurrenceOn: k(2) });
            // The same day again makes nothing.
            expect((await run(2)).created).toBe(0);
            // After an outage only the latest due occurrence is made, the rest counted.
            const late = await run(10);
            expect(late).toMatchObject({ created: 1, skippedOccurrences: 7 });
            expect((await copiesOf(rule.id)).map((c) => dayKey(c.occurrenceOn!))).toEqual([k(2), k(10)]);
            expect((await getWorkItemSeries(member, src.id)).rule).toMatchObject({ nextOccurrenceOn: k(11), occurrenceCount: 2 });
            // The job's wiring runs the same for a workspace; its real "today" is earlier, so it makes nothing.
            expect(await runPmWorkItemRecurrence({ tenantId: A })).toMatchObject({ created: 0 });
            await removeWorkItemRecurrence(member, src.id);
        });

        it('a copy of an item from outside is from outside too, with the sub-items it brings (6.3e2)', async () => {
            const member = as('member', 'MEMBER');
            const src = await item(`Asked by mail ${SUITE}`, 1);
            await createWorkItem(member, { projectId, typeId, title: 'Look into it', parentId: src.id });
            const rule = await setWorkItemRecurrence(member, src.id, { ...RULE });
            const lastCopy = async () => {
                const last = (await copiesOf(rule.id)).at(-1)!;
                return { OR: [{ id: last.id }, { parentId: last.id }] };
            };
            const outside = async () => prisma.workItem.findMany({ where: await lastCopy(), orderBy: { number: 'asc' }, select: { title: true, fromOutside: true } });
            expect(await run(2)).toMatchObject({ created: 1 });
            expect(await outside()).toEqual([{ title: src.title, fromOutside: false }, { title: 'Look into it', fromOutside: false }]);
            await prisma.workItem.update({ where: { id: src.id }, data: { fromOutside: true } });
            expect(await run(3)).toMatchObject({ created: 1 });
            const asked = [{ title: src.title, fromOutside: true }, { title: 'Look into it', fromOutside: true }];
            expect(await outside()).toEqual(asked);
            // What was copied before the mark is given it by the migration.
            await prisma.workItem.updateMany({ where: await lastCopy(), data: { fromOutside: false } });
            await markFromOutside(prisma);
            expect(await outside()).toEqual(asked);
            // A sub-item can be from outside beneath one that is not.
            await prisma.workItem.update({ where: { id: src.id }, data: { fromOutside: false } });
            await createWorkItem(member, { projectId, typeId, title: 'And answer', parentId: src.id });
            await prisma.workItem.updateMany({ where: { parentId: src.id, title: 'Look into it' }, data: { fromOutside: true } });
            expect(await run(4)).toMatchObject({ created: 1 });
            const mixed = [{ title: src.title, fromOutside: false }, { title: 'Look into it', fromOutside: true }, { title: 'And answer', fromOutside: false }];
            expect(await outside()).toEqual(mixed);
            await removeWorkItemRecurrence(member, src.id);
        });

        it('stops at the end it was given, ending the rule', async () => {
            const member = as('member', 'MEMBER');
            const src = await item(`Twice ${SUITE}`, 1);
            const rule = await setWorkItemRecurrence(member, src.id, { ...RULE, maxOccurrences: 2 });
            expect((await run(2)).created).toBe(1);
            expect((await getWorkItemSeries(member, src.id)).rule).toMatchObject({ nextOccurrenceOn: null, heldReason: 'ENDED' });
            expect((await run(5)).created).toBe(0);
            expect(await prisma.auditLog.count({ where: { tenantId: A, entityId: rule.id, action: 'RECURRENCE_ENDED' } })).toBe(1);
            await removeWorkItemRecurrence(member, src.id);
        });
    });

    describe('holds', () => {
        it('an owner without the create key holds the rule as the system user, naming the owner; resuming makes the caller the owner', async () => {
            const other = as('other', 'MEMBER');
            const src = await item(`Owner ${SUITE}`, 1);
            const rule = await setWorkItemRecurrence(other, src.id, { ...RULE });
            await prisma.tenantMembership.update({ where: { tenantId_userId: { tenantId: A, userId: users.other } }, data: { role: 'READER' } });
            expect(await run(2)).toMatchObject({ created: 0, held: 1 });
            const held = (await getWorkItemSeries(as('member', 'MEMBER'), src.id)).rule;
            expect(held).toMatchObject({ heldReason: 'OWNER_NOT_PERMITTED', ownerUserId: users.other });
            const entry = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: A, entityId: rule.id, action: 'RECURRENCE_HELD' } });
            expect(entry.userId).not.toBe(users.other);
            expect(entry.metadataJson).toMatchObject({ reason: 'OWNER_NOT_PERMITTED', ownerUserId: users.other });
            // A hold keeps the owner; resuming makes the caller its owner.
            const member = as('member', 'MEMBER');
            expect(await setWorkItemRecurrence(member, src.id, { ...RULE, onHold: true })).toMatchObject({ ownerUserId: users.other, heldReason: 'OWNER_NOT_PERMITTED' });
            const resumed = await setWorkItemRecurrence(member, src.id, { ...RULE });
            expect(resumed).toMatchObject({ ownerUserId: users.member, heldAt: null });
            const actions = await prisma.auditLog.findMany({ where: { tenantId: A, entityId: rule.id, action: { in: ['RECURRENCE_UPDATED', 'RECURRENCE_RESUMED'] } }, orderBy: { createdAt: 'asc' } });
            expect(actions.map((a) => a.action)).toEqual(['RECURRENCE_UPDATED', 'RECURRENCE_RESUMED']);
            await prisma.tenantMembership.update({ where: { tenantId_userId: { tenantId: A, userId: users.other } }, data: { role: 'EDITOR' } });
            await removeWorkItemRecurrence(member, src.id);
        });

        it('a removed owner, a deleted source and an archived project each hold the rule with its reason', async () => {
            const leaver = as('leaver', 'MEMBER');
            const member = as('member', 'MEMBER');
            const gone = await item(`Gone ${SUITE}`, 1);
            await setWorkItemRecurrence(leaver, gone.id, { ...RULE });
            const membership = await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: A, userId: users.leaver } });
            await removeTenantMember(as('owner', 'OWNER'), { membershipId: membership.id });
            const deleted = await item(`Deleted ${SUITE}`, 1);
            await setWorkItemRecurrence(member, deleted.id, { ...RULE });
            await deleteWorkItem(as('owner', 'OWNER'), deleted.id);
            const archivedProject = (await createProject(as('owner', 'OWNER'), { teamId, name: 'Archived', keyPrefix: 'RPA' })).id;
            const shelved = await createWorkItem(member, { projectId: archivedProject, typeId, title: 'Shelved', dueDate: k(1) });
            await setWorkItemRecurrence(member, shelved.id, { ...RULE });
            await setProjectArchived(as('owner', 'OWNER'), archivedProject, true);

            expect(await run(2)).toMatchObject({ created: 0, held: 3 });
            const reasons = await prisma.workItemRecurrence.findMany({
                where: { tenantId: A, sourceWorkItemId: { in: [gone.id, deleted.id, shelved.id] } },
                select: { sourceWorkItemId: true, heldReason: true },
            });
            expect(Object.fromEntries(reasons.map((r) => [r.sourceWorkItemId, r.heldReason]))).toEqual({
                [gone.id]: 'OWNER_NOT_ACTIVE',
                [deleted.id]: 'SOURCE_DELETED',
                [shelved.id]: 'PROJECT_ARCHIVED',
            });
            await setProjectArchived(as('owner', 'OWNER'), archivedProject, false);
        });

        it('an archived type holds the rule once instead of failing every night; restoring it, or another type, and a resume make copies again (#6903)', async () => {
            const owner = as('owner', 'OWNER');
            const member = as('member', 'MEMBER');
            const round = (await createWorkItemType(owner, { name: `Round ${SUITE}` })).id;
            const back = await item(`Back ${SUITE}`, 1, { typeId: round });
            const changed = await item(`Changed ${SUITE}`, 1, { typeId: round });
            const rules = [await setWorkItemRecurrence(member, back.id, { ...RULE }), await setWorkItemRecurrence(as('other', 'MEMBER'), changed.id, { ...RULE })];
            const reasons = async () => (await Promise.all([back, changed].map((i) => getWorkItemSeries(member, i.id)))).map((s) => s.rule!.heldReason);
            await updateWorkItemType(owner, round, { archived: true });

            // The first night holds both, says so as the system user, and leaves their dates.
            expect(await run(2)).toMatchObject({ created: 0, held: 2, failed: 0 });
            expect(await reasons()).toEqual(['SOURCE_TYPE_ARCHIVED', 'SOURCE_TYPE_ARCHIVED']);
            const entry = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: A, entityId: rules[1]!.id, action: 'RECURRENCE_HELD' } });
            expect(entry.userId).not.toBe(users.other);
            expect(entry.metadataJson).toMatchObject({ reason: 'SOURCE_TYPE_ARCHIVED', ownerUserId: users.other });
            // The next night has nothing to try, so nothing fails.
            expect(await run(3)).toMatchObject({ rules: 0, created: 0, held: 0, failed: 0 });

            // Resumed while the type is still archived, it is held again.
            await setWorkItemRecurrence(member, back.id, { ...RULE });
            expect(await run(3)).toMatchObject({ created: 0, held: 1, failed: 0 });
            // Another type for one item, the type back for the other, and a resume each.
            await updateWorkItem(member, changed.id, { typeId });
            await setWorkItemRecurrence(member, changed.id, { ...RULE });
            await updateWorkItemType(owner, round, { archived: false });
            await setWorkItemRecurrence(member, back.id, { ...RULE });
            expect(await reasons()).toEqual([null, null]);
            expect(await run(3)).toMatchObject({ created: 2, held: 0, failed: 0 });
            for (const [n, rule] of rules.entries()) {
                expect((await copiesOf(rule.id)).map((c) => dayKey(c.occurrenceOn!))).toEqual([k(3)]);
                await removeWorkItemRecurrence(member, [back, changed][n]!.id);
            }
        });
    });

    describe('stopping a repeat', () => {
        it('deletes the rule and keeps its items, no longer linked to it', async () => {
            const member = as('member', 'MEMBER');
            const src = await item(`Stop ${SUITE}`, 1);
            const rule = await setWorkItemRecurrence(member, src.id, { ...RULE });
            await run(2);
            const [copy] = await copiesOf(rule.id);
            expect(await reason(removeWorkItemRecurrence(as('viewer', 'VIEWER', A, 'READER'), src.id))).toBe('PM_WORK_ITEMS_EDIT_REQUIRED');
            expect(await removeWorkItemRecurrence(member, src.id)).toEqual({ removed: true });
            const kept = await prisma.workItem.findUniqueOrThrow({ where: { id: copy!.id }, select: { recurrenceId: true, occurrenceOn: true, deletedAt: true } });
            expect(kept).toMatchObject({ recurrenceId: null, deletedAt: null });
            expect(dayKey(kept.occurrenceOn!)).toBe(k(2));
            expect(await reason(removeWorkItemRecurrence(member, src.id))).toMatch(/404/);
            expect(await prisma.auditLog.count({ where: { tenantId: A, entityId: rule.id, action: 'RECURRENCE_REMOVED' } })).toBe(1);
        });
    });

    // Last: it empties workspace B.
    it('the purge of a deleted workspace takes an item with a repeat, and its cycle, milestone and assignee after it', async () => {
        const ownerB = as('ownerB', 'OWNER', B);
        const { id, projectId: projectB, teamId: teamB } = await prisma.workItem.findFirstOrThrow({
            where: { tenantId: B, repeat: { isNot: null } },
            select: { id: true, projectId: true, teamId: true },
        });
        const cycle = await createCycle(ownerB, { teamId: teamB, startsOn: k(1), endsOn: k(7) });
        const milestone = await createMilestone(ownerB, projectB, { name: 'Named' });
        await prisma.workItem.update({ where: { id }, data: { assigneeId: users.ownerB, cycleId: cycle.id, milestoneId: milestone.id } });
        await prisma.tenant.update({ where: { id: B }, data: { deletedAt: new Date() } });

        await purgeSoftDeletedTenants({ tenantId: B });

        const where = { where: { tenantId: B } };
        expect(await prisma.workItem.count(where)).toBe(0);
        expect(await prisma.workItemRecurrence.count(where)).toBe(0);
        expect(await prisma.cycle.count(where)).toBe(0);
        expect(await prisma.milestone.count(where)).toBe(0);
        expect(await prisma.tenantMembership.count(where)).toBe(0);
        expect(await prisma.workItemRecurrence.count({ where: { tenantId: A } })).toBeGreaterThan(0);
    });
});
