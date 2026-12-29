/**
 * Waiting on (Islestone module A10a), against a real database, as `app_user`:
 *
 *   - what migration `20261222100000_pm_waiting_on` adds beyond Prisma, in
 *     the catalogue and by its bite: the member key (RESTRICT), the CHECK
 *     that a closed item waits on nobody, the transition trigger firing on
 *     the column;
 *   - the single-field write: an active member holding a module role only,
 *     the version increases, `If-Match` honoured, a closed item refused,
 *     audited;
 *   - every state path that closes an item clears it (single, bulk, board,
 *     duplicate, a state's delete), and a create into a closed state with
 *     one is refused;
 *   - the list filter (ids and `none`);
 *   - a member's removal clears it, audited; a deactivated member stays
 *     named;
 *   - a repeat's copy takes its source's, but nobody when that person is not
 *     an active member or the copy starts closed; an intake accept names one;
 *   - who may set it (a Member yes, a Viewer no).
 *
 * Islestone's `tests/integration/waiting-on.test.ts`, same licensor, on the
 * module's tables, keys and contexts. Its bells are `pm-bells.test.ts`'s.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { DB_AVAILABLE } from './db-helper';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { addDays, dayKey } from '@/app-layer/domain/pm/cycle';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { cycleToday } from '@/app-layer/usecases/pm/cycle';
import { acceptIntakeRequest } from '@/app-layer/usecases/pm/intake-request';
import { createProject } from '@/app-layer/usecases/pm/project';
import { setWorkItemRecurrence } from '@/app-layer/usecases/pm/recurrence';
import { runWorkspaceRecurrences } from '@/app-layer/usecases/pm/recurrence-run';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, getWorkItem, listWorkItems, setWorkItemState, setWorkItemWaitingOn } from '@/app-layer/usecases/pm/work-item';
import { bulkSetWorkItemState } from '@/app-layer/usecases/pm/work-item-bulk';
import { moveWorkItemOnBoard } from '@/app-layer/usecases/pm/work-item-moves';
import { addWorkItemRelation } from '@/app-layer/usecases/pm/work-item-relations';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { createWorkflowState, deleteWorkflowState, listWorkflowStates, updateWorkflowState } from '@/app-layer/usecases/pm/workflow-state';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-wait-a-${SUITE}`;
const ORG = `pm-wait-org-${SUITE}`;
const users: Record<string, string> = {};
const memberships: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

/** A context of `key`, holding `pmRole`'s keys. */
function as(key: string, pmRole: string | null, inflectRole: Role = 'OWNER', heldModules: GrantedModuleId[] = ['PM']) {
    const moduleRoles = pmRole ? { PM: pmRole } : {};
    return makeRequestContext(inflectRole, {
        tenantId: A,
        tenantSlug: A,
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

describeFn('waiting on', () => {
    let today: Date;
    const k = (n: number) => dayKey(addDays(today, n));
    let teamId = '';
    let projectId = '';
    let typeId = '';
    let todoId = '';
    let doneId = '';
    let cancelledId = '';

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = A;
        today = cycleToday();
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const [key, role] of [['owner', 'OWNER'], ['member', 'EDITOR'], ['viewer', 'READER'], ['leaver', 'EDITOR'], ['paused', 'EDITOR'], ['stranger', null]] as Array<[string, Role | null]>) {
            const email = `pm-wait-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
            if (role) memberships[key] = (await prisma.tenantMembership.create({ data: { tenantId: A, userId: users[key]!, role } })).id;
        }
        const owner = as('owner', 'OWNER');
        teamId = (await createTeam(owner, { name: 'Core' })).id;
        projectId = (await createProject(owner, { teamId, name: 'Waiting', keyPrefix: 'WAI' })).id;
        typeId = (await listWorkItemTypes(owner))[0]!.id;
        const states = await listWorkflowStates(owner, teamId);
        todoId = states.find((s) => s.isDefault)!.id;
        doneId = states.find((s) => s.category === 'DONE')!.id;
        cancelledId = states.find((s) => s.category === 'CANCELLED')!.id;
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A]);
        await prisma.tenant.updateMany({ where: { id: A }, data: { deletedAt: new Date() } });
        await prisma.workItem.updateMany({ where: { tenantId: A }, data: { assigneeId: null, waitingOnUserId: null } });
        // The bells the writes above rang (A12b).
        await prisma.notification.deleteMany({ where: { tenantId: A } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: A } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: A } });
        await prisma.tenant.deleteMany({ where: { id: A } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    const newItem = (title: string, extra: Record<string, unknown> = {}) => createWorkItem(as('owner', 'OWNER'), { projectId, typeId, title, ...extra });
    const waitingOf = async (id: string) => (await prisma.workItem.findUnique({ where: { id }, select: { waitingOnUserId: true } }))?.waitingOnUserId;
    const transitionsOf = (id: string) =>
        prisma.workItemTransition.findMany({ where: { tenantId: A, workItemId: id }, orderBy: { id: 'asc' }, select: { waitingOnUserId: true, stateCategory: true } });

    describe('what the migration adds', () => {
        it('the catalogue: the member key is RESTRICT, the CHECK exists, the update trigger watches the column', async () => {
            const fk = await prisma.$queryRaw<Array<{ deltype: string }>>`
                SELECT c.confdeltype::text AS deltype FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
                 WHERE n.nspname = 'pm' AND c.conname = 'WorkItem_tenantId_waitingOnUserId_fkey'`;
            expect(fk).toEqual([{ deltype: 'r' }]);
            const check = await prisma.$queryRaw<Array<{ def: string }>>`
                SELECT pg_get_constraintdef(c.oid)::text AS def FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
                 WHERE n.nspname = 'pm' AND c.conname = 'WorkItem_waiting_on_open_only'`;
            expect(check[0]?.def).toMatch(/waitingOnUserId/);
            const trigger = await prisma.$queryRaw<Array<{ def: string }>>`
                SELECT pg_get_triggerdef(t.oid)::text AS def FROM pg_trigger t
                  JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = 'pm' AND t.tgname = 'work_item_transition_update'`;
            expect(trigger[0]?.def).toMatch(/UPDATE OF "stateId", "cycleId", "milestoneId", "waitingOnUserId", "waitingOnFirmId", "projectId", "deletedAt"/);
        });

        it('the CHECK refuses a closed item that names someone, and the key a person who is no member, whatever wrote them', async () => {
            const item = await newItem('check bite', { waitingOnUserId: users.member });
            expect(await refusal(prisma.workItem.update({ where: { id: item.id }, data: { stateId: doneId, stateCategory: 'DONE' } }))).toMatch(/WorkItem_waiting_on_open_only/);
            expect(await refusal(prisma.workItem.update({ where: { id: item.id }, data: { waitingOnUserId: users.stranger } }))).toMatch(/Foreign key|WorkItem_tenantId_waitingOnUserId/i);
            expect(await refusal(prisma.tenantMembership.delete({ where: { id: memberships.member! } }))).toMatch(/Foreign key|waitingOnUserId/i);
        });
    });

    describe('the single-field write', () => {
        it('names an active member, increases the version, honours If-Match, records a transition, is audited', async () => {
            const member = as('member', 'MEMBER');
            const item = await newItem('ask the owner');
            const before = await transitionsOf(item.id);
            const after = await setWorkItemWaitingOn(member, item.id, { userId: users.owner! }, item.version);
            expect(after).toMatchObject({ waitingOnUserId: users.owner, version: item.version + 1 });
            const rows = await transitionsOf(item.id);
            expect(rows).toHaveLength(before.length + 1);
            expect(rows.at(-1)?.waitingOnUserId).toBe(users.owner);
            // The same person again writes nothing.
            await setWorkItemWaitingOn(member, item.id, { userId: users.owner! });
            expect(await transitionsOf(item.id)).toHaveLength(rows.length);
            expect((await getWorkItem(member, item.id)).version).toBe(after.version);
            // A stale version is a 409.
            expect(await reason(setWorkItemWaitingOn(member, item.id, { userId: users.member! }, item.version))).toBe('VERSION_CONFLICT');
            // It makes nobody accountable, and nobody a watcher.
            expect(after.assigneeId).toBeNull();
            expect(await prisma.workItemWatcher.count({ where: { tenantId: A, workItemId: item.id } })).toBe(0);
            expect((await setWorkItemWaitingOn(member, item.id, { userId: null })).waitingOnUserId).toBeNull();
            const entries = await prisma.auditLog.findMany({ where: { tenantId: A, action: 'WORK_ITEM_WAITING_ON_CHANGED', entityId: item.id }, orderBy: { createdAt: 'asc' } });
            expect(entries.map((e) => e.metadataJson)).toEqual([
                expect.objectContaining({ fromUserId: null, toUserId: users.owner }),
                expect.objectContaining({ fromUserId: users.owner, toUserId: null }),
            ]);
        });

        it('refuses a person who is no member, a closed item and a Viewer', async () => {
            const member = as('member', 'MEMBER');
            const item = await newItem('refusals');
            expect(await refusal(setWorkItemWaitingOn(member, item.id, { userId: users.stranger! }))).toBe('The person it waits on must be an active member who can see this project.');
            expect(await reason(setWorkItemWaitingOn(as('viewer', 'VIEWER', 'READER'), item.id, { userId: users.member! }))).toBe('PM_WORK_ITEMS_EDIT_REQUIRED');
            await setWorkItemState(member, item.id, { stateId: doneId });
            expect(await reason(setWorkItemWaitingOn(member, item.id, { userId: users.member! }))).toBe('ITEM_CLOSED');
            // Clearing a closed item's (already empty) value is a no-op, not a refusal.
            expect((await setWorkItemWaitingOn(member, item.id, { userId: null })).waitingOnUserId).toBeNull();
        });

        it('a create may name one, but not into a closed state', async () => {
            const made = await newItem('created waiting', { waitingOnUserId: users.member });
            expect(made.waitingOnUserId).toBe(users.member);
            const entry = await prisma.auditLog.findFirst({ where: { tenantId: A, action: 'WORK_ITEM_CREATED', entityId: made.id } });
            expect(entry?.metadataJson).toMatchObject({ waitingOnUserId: users.member });
            expect(await reason(newItem('closed at birth', { waitingOnUserId: users.member, stateId: doneId }))).toBe('ITEM_CLOSED');
            expect(await reason(newItem('waits on a stranger', { waitingOnUserId: users.stranger }))).toBe('NOT_A_MEMBER');
        });
    });

    describe('every move into a closed state clears it', () => {
        const waiting = (title: string) => newItem(title, { waitingOnUserId: users.member });

        it('a single state change, and a reopen does not restore it', async () => {
            const owner = as('owner', 'OWNER');
            const item = await waiting('single');
            await setWorkItemState(owner, item.id, { stateId: doneId });
            expect(await waitingOf(item.id)).toBeNull();
            await setWorkItemState(owner, item.id, { stateId: todoId });
            expect(await waitingOf(item.id)).toBeNull();
            expect((await transitionsOf(item.id)).map((t) => [t.stateCategory, t.waitingOnUserId])).toEqual([
                ['UNSTARTED', users.member],
                ['DONE', null],
                ['UNSTARTED', null],
            ]);
        });

        it('the bulk state change', async () => {
            const a = await waiting('bulk a');
            const b = await waiting('bulk b');
            await bulkSetWorkItemState(as('owner', 'OWNER'), { workItemIds: [a.id, b.id], stateCategory: 'CANCELLED' });
            expect(await waitingOf(a.id)).toBeNull();
            expect(await waitingOf(b.id)).toBeNull();
        });

        it('a board drop', async () => {
            const item = await waiting('board');
            await moveWorkItemOnBoard(as('owner', 'OWNER'), item.id, { stateId: doneId });
            expect(await waitingOf(item.id)).toBeNull();
        });

        it('marking a duplicate', async () => {
            const owner = as('owner', 'OWNER');
            const original = await newItem('original');
            const dup = await waiting('duplicate');
            await addWorkItemRelation(owner, dup.id, { type: 'DUPLICATES', toId: original.id });
            expect(await waitingOf(dup.id)).toBeNull();
            expect((await getWorkItem(owner, dup.id)).stateId).toBe(cancelledId);
        });

        it("a state's delete that moves its items into a closed state", async () => {
            const owner = as('owner', 'OWNER');
            const parked = await createWorkflowState(owner, teamId, { name: `Parked ${SUITE}`, category: 'STARTED' });
            const item = await waiting('in a doomed state');
            await setWorkItemState(owner, item.id, { stateId: parked.id });
            expect(await waitingOf(item.id)).toBe(users.member);
            await deleteWorkflowState(owner, teamId, parked.id, { moveToStateId: doneId });
            expect(await waitingOf(item.id)).toBeNull();
        });
    });

    it('the list filter reads ids and none', async () => {
        const owner = as('owner', 'OWNER');
        const named = await newItem('filter named', { waitingOnUserId: users.owner });
        const nobody = await newItem('filter nobody');
        const ids = async (waitingOnId: string) => (await listWorkItems(owner, { projectId, waitingOnId, limit: 100 })).items.map((i) => i.id);
        expect(await ids(users.owner!)).toEqual([named.id]);
        const none = await ids('none');
        expect(none).toContain(nobody.id);
        expect(none).not.toContain(named.id);
        expect(await ids(`none,${users.owner}`)).toEqual(expect.arrayContaining([nobody.id, named.id]));
        // `me` is the caller, never the person a client names (A12a, My Work's "Waiting on me").
        expect(await ids('me')).toEqual([named.id]);
        expect(await ids('me,none')).toEqual(expect.arrayContaining([nobody.id, named.id]));
        const theirs = (await listWorkItems(as('member', 'MEMBER'), { projectId, waitingOnId: 'me', limit: 100 })).items.map((i) => i.id);
        expect(theirs).not.toContain(named.id);
    });

    it('a deactivated member stays named; removing a member clears it, audited, versions increased', async () => {
        const owner = as('owner', 'OWNER');
        const item = await newItem('waits on a leaver', { waitingOnUserId: users.leaver });
        await prisma.tenantMembership.update({ where: { id: memberships.leaver! }, data: { status: 'DEACTIVATED' } });
        expect(await waitingOf(item.id)).toBe(users.leaver);
        const before = (await getWorkItem(owner, item.id)).version;
        await removeTenantMember(owner, { membershipId: memberships.leaver! });
        expect(await getWorkItem(owner, item.id)).toMatchObject({ waitingOnUserId: null, version: before + 1 });
        const entries = await prisma.auditLog.findMany({ where: { tenantId: A, action: 'WORK_ITEMS_WAITING_ON_CLEARED_ON_MEMBER_REMOVAL' } });
        expect(entries).toHaveLength(1);
        expect(entries[0]!.metadataJson).toMatchObject({ targetUserId: users.leaver, itemCount: 1 });
    });

    describe('what makes items for people', () => {
        const run = async (n: number) => runWorkspaceRecurrences(await buildTenantSystemJobContext({ tenantId: A, job: 'pm-work-item-recurrence' }), addDays(today, n));
        const copyOf = (recurrenceId: string) => prisma.workItem.findFirst({ where: { tenantId: A, recurrenceId }, orderBy: { occurrenceOn: 'desc' }, select: { id: true, waitingOnUserId: true } });
        const RULE = { frequency: 'DAILY' as const, interval: 1, weekdays: [], leadDays: 0 };

        it("a repeat's copy takes its source's, but nobody once that person is no active member or the copy starts closed", async () => {
            const owner = as('owner', 'OWNER');
            const member = as('member', 'MEMBER');
            const source = await createWorkItem(member, { projectId, typeId, title: 'daily check-in', dueDate: k(0), waitingOnUserId: users.paused });
            const rule = await setWorkItemRecurrence(member, source.id, RULE);
            expect((await run(1)).created).toBe(1);
            expect((await copyOf(rule.id))?.waitingOnUserId).toBe(users.paused);

            await prisma.tenantMembership.update({ where: { id: memberships.paused! }, data: { status: 'DEACTIVATED' } });
            expect((await run(2)).created).toBe(1);
            const second = (await copyOf(rule.id))!;
            expect(second.waitingOnUserId).toBeNull();
            const entry = await prisma.auditLog.findFirst({ where: { tenantId: A, action: 'WORK_ITEM_CREATED', entityId: second.id } });
            expect(entry?.metadataJson).toMatchObject({ skipped: [`waitingOn:${users.paused}`] });

            // A team whose new items start closed: the copy is made, waiting on nobody.
            await prisma.tenantMembership.update({ where: { id: memberships.paused! }, data: { status: 'ACTIVE' } });
            await updateWorkflowState(owner, teamId, doneId, { isDefault: true });
            expect(await run(3)).toMatchObject({ created: 1, failed: 0 });
            expect((await copyOf(rule.id))?.waitingOnUserId).toBeNull();
            await updateWorkflowState(owner, teamId, todoId, { isDefault: true });
        });

        it('an intake accept names one', async () => {
            const owner = as('owner', 'OWNER');
            const request = await prisma.intakeRequest.create({ data: { tenantId: A, projectId, channel: 'INTERNAL_FORM', title: 'Asked', requesterUserId: users.owner } });
            const accepted = await acceptIntakeRequest(owner, request.id, { typeId, waitingOnUserId: users.member }, request.version);
            expect(await waitingOf(accepted.workItemId!)).toBe(users.member);
        });
    });
});
