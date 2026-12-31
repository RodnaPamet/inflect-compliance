/**
 * The automation outbox (Islestone module A35a), against a real database:
 *
 *   - what migration `20270121100000_pm_automation_rules` declares that Prisma
 *     cannot: the CHECKs, the Next key that nulls its own column only, the
 *     grants, and the isolation of both tables (another workspace, and a
 *     context that does not hold PM, see nothing);
 *   - a change is recorded with its event in one transaction, or neither is;
 *     only where a rule that is On listens, the workspace's or the project's;
 *   - each event's key and payload: the version the change left the item at,
 *     ids and names only, and the actor;
 *   - a member's removal, in Platform's own transaction, that completes a
 *     review: the event, the bells and the change notices come with it, and
 *     none of them when the removal rolls back.
 *
 * No rule can be made through the app yet, so each is a row here. Nothing
 * handles what is queued: the engine's own suite does (A35b).
 */
import { PrismaClient, type Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { recordWorkItemEvent } from '@/app-layer/usecases/pm/automation-events';
import { createCycle, cycleToday, deleteCycle, setWorkItemCycle } from '@/app-layer/usecases/pm/cycle';
import { rolloverWorkspaceCycles } from '@/app-layer/usecases/pm/cycle-rollover';
import { createMilestone, deleteMilestone, setWorkItemMilestone } from '@/app-layer/usecases/pm/milestone';
import { createPage, deletePage, movePage, renamePage, restorePage } from '@/app-layer/usecases/pm/page';
import { addPageComment } from '@/app-layer/usecases/pm/page-comment';
import { createProject } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { assignWorkItem, createWorkItem, deleteWorkItem, restoreWorkItem, setWorkItemState, setWorkItemWaitingOn, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { bulkAssignWorkItems, bulkDeleteWorkItems, bulkSetWorkItemDueDate, bulkSetWorkItemState } from '@/app-layer/usecases/pm/work-item-bulk';
import { addComment } from '@/app-layer/usecases/pm/work-item-collab';
import { getWorkItemReview, respondToReviewStep, sendWorkItemReview, setWorkItemReviewSteps } from '@/app-layer/usecases/pm/work-item-review';
import { moveWorkItemToProject, reparentWorkItem } from '@/app-layer/usecases/pm/work-item-moves';
import { addWorkItemRelation, removeWorkItemRelation } from '@/app-layer/usecases/pm/work-item-relations';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { createWorkflowState, deleteWorkflowState, listWorkflowStates } from '@/app-layer/usecases/pm/workflow-state';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { addDays, dayKey } from '@/app-layer/domain/pm/cycle';
import { runInTenantContext } from '@/lib/db-context';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import type { GrantedModuleId } from '@/lib/modules/gate';
import type { AutomationEventName } from '@/lib/pm/automation/events';
import { runInPmContext } from '@/lib/pm/db-context';
import { encryptField, hashForLookup } from '@/lib/security/encryption';

jest.mock('@/app-layer/jobs/queue', () => ({ ...jest.requireActual('@/app-layer/jobs/queue'), enqueue: async () => ({ id: 'queued' }) }));
/** Every change notice published, oldest first. */
const mockNotices: Array<Record<string, unknown>> = [];
jest.mock('@/lib/pm/live/publish', () => ({
    ...jest.requireActual('@/lib/pm/live/publish'),
    publishChangeNotices: async (_tenantId: string, notices: Array<Record<string, unknown>>) => {
        mockNotices.push(...notices);
        return true;
    },
}));

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-ae-a-${SUITE}`;
const B = `pm-ae-b-${SUITE}`;
const ORG = `pm-ae-org-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

function as(key: string, tenantId = A, heldModules: GrantedModuleId[] = ['PM']) {
    const moduleRoles = { PM: 'OWNER' };
    return makeRequestContext('OWNER', {
        tenantId,
        tenantSlug: tenantId,
        userId: users[key],
        heldModules,
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole('OWNER'), moduleRoles as never),
    });
}

const refusal = (p: Promise<unknown>) => p.then(() => 'written', (e: Error) => e.message);
const day = (n: number) => dayKey(addDays(cycleToday(), n));

describeFn('the automation outbox', () => {
    let teamId = '';
    let typeId = '';
    let projectId = '';
    let otherProjectId = '';
    const states: Record<string, string> = {};

    /** A rule row that is On, unless `over` says otherwise. */
    const rule = (triggerEvent: string, over: Partial<Prisma.PmAutomationRuleUncheckedCreateInput> = {}) =>
        prisma.pmAutomationRule.create({
            data: { tenantId: A, name: `On ${triggerEvent}`, status: 'ENABLED', triggerEvent, actionType: 'NOTIFY', actionConfigJson: encryptField('{}'), createdByUserId: users.owner!, updatedByUserId: users.owner!, ...over },
        });
    /** Listen to every one of these, and to nothing else. */
    async function listen(...events: AutomationEventName[]) {
        await prisma.pmAutomationRule.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.automationEvent.deleteMany({ where: { tenantId: { in: [A, B] } } });
        for (const e of events) await rule(e);
    }
    const events = () => prisma.automationEvent.findMany({ where: { tenantId: A }, orderBy: [{ createdAt: 'asc' }, { event: 'asc' }, { stableKey: 'asc' }] });
    /** Each event as `NAME key`, and the table emptied for the next step. */
    async function drained(): Promise<string[]> {
        const rows = await events();
        await prisma.automationEvent.deleteMany({ where: { tenantId: A } });
        return rows.map((r) => `${r.event} ${r.stableKey}`);
    }
    const item = async (title = 'Fix the gate', over: Record<string, unknown> = {}) => createWorkItem(as('owner'), { projectId, typeId, title, ...over });
    const versionOf = async (id: string) => (await prisma.workItem.findUniqueOrThrow({ where: { id }, select: { version: true } })).version;

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const key of ['owner', 'mate', 'ownerB']) {
            const email = `pm-ae-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
            const tenantId = key === 'ownerB' ? B : A;
            await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role: 'OWNER' } });
            await prisma.tenantModuleRole.create({ data: { tenantId, userId: users[key]!, module: 'PM', role: 'OWNER' } });
        }
        const owner = as('owner');
        teamId = (await createTeam(owner, { name: 'Core' })).id;
        typeId = (await listWorkItemTypes(owner))[0]!.id;
        projectId = (await createProject(owner, { teamId, name: 'Website', keyPrefix: 'WEB' })).id;
        otherProjectId = (await createProject(owner, { teamId, name: 'Runbooks', keyPrefix: 'RUN' })).id;
        for (const s of await listWorkflowStates(owner, teamId)) states[s.category] ??= s.id;
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        const tenants = { tenantId: { in: [A, B] } };
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: { in: [A, B] } }, data: { deletedAt: new Date() } });
        await prisma.workItem.updateMany({ where: tenants, data: { assigneeId: null, waitingOnUserId: null, cycleId: null } });
        await prisma.notification.deleteMany({ where: tenants });
        await prisma.notificationOutbox.deleteMany({ where: tenants });
        await prisma.tenantMembership.deleteMany({ where: tenants });
        await prisma.tenant.deleteMany({ where: { id: { in: [A, B] } } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    describe('what is recorded, and when', () => {
        it('nothing while no rule listens, whatever the rule is short of being On', async () => {
            await listen();
            await rule('WORK_ITEM_CREATED', { status: 'DRAFT' });
            await rule('WORK_ITEM_CREATED', { status: 'DISABLED' });
            await rule('WORK_ITEM_CREATED', { status: 'ARCHIVED', deletedAt: new Date() });
            await rule('WORK_ITEM_CREATED', { heldAt: new Date(), holdReason: 'REPEATED_FAILURES' });
            await rule('WORK_ITEM_CREATED', { projectId: otherProjectId });
            await rule('WORK_ITEM_DELETED');
            await item();
            expect(await events()).toEqual([]);
        });

        it("a project's rule hears its project's events, and one event is one row however many listen", async () => {
            await listen('WORK_ITEM_CREATED');
            await rule('WORK_ITEM_CREATED', { projectId });
            const made = await item();
            expect(await drained()).toEqual([`WORK_ITEM_CREATED ${made.id}`]);
        });

        it('the payload is ids and enum values, with the actor, and never a word of the item', async () => {
            await listen('WORK_ITEM_CREATED', 'WORK_ITEM_UPDATED');
            const made = await item('Secret title', { description: 'Secret text', assigneeId: users.mate });
            await updateWorkItem(as('mate'), made.id, { title: 'Another secret', priority: 'HIGH' }, 1);
            const [created, updated] = await events();
            expect(created).toMatchObject({ entityType: 'WorkItem', entityId: made.id, projectId, actorUserId: users.owner, actorType: 'USER', depth: 0, rootExecutionId: null, attempts: 0, gaveUpAt: null });
            expect(created!.dataJson).toEqual({ projectId, teamId, version: 1, typeId, stateId: made.stateId, stateCategory: 'UNSTARTED', priority: 'NONE', assigneeId: users.mate, parentId: null });
            expect(updated).toMatchObject({ stableKey: `${made.id}:v2`, actorUserId: users.mate });
            expect(updated!.dataJson).toEqual({ projectId, teamId, version: 2, changed: ['title', 'priority'] });
            expect(JSON.stringify([created, updated])).not.toContain('ecret');
        });

        it('a change that is refused after it was written leaves neither the change nor an event', async () => {
            await listen('WORK_ITEM_UPDATED');
            const made = await item();
            const owner = as('owner');
            const outcome = await refusal(
                runInPmContext(owner, async (db) => {
                    await db.workItem.update({ where: { id: made.id }, data: { version: { increment: 1 } } });
                    recordWorkItemEvent(db, owner, 'WORK_ITEM_UPDATED', { id: made.id, projectId, teamId }, { changed: ['title'] });
                    throw new Error('refused at the end');
                }),
            );
            expect(outcome).toBe('refused at the end');
            expect([await versionOf(made.id), await events()]).toEqual([1, []]);
        });

        it('two changes of one name to one item in one transaction are two events', async () => {
            await listen('WORK_ITEM_UPDATED');
            const made = await item();
            const owner = as('owner');
            await runInPmContext(owner, async (db) => {
                for (const field of ['title', 'priority']) recordWorkItemEvent(db, owner, 'WORK_ITEM_UPDATED', { id: made.id, projectId, teamId }, { changed: [field] });
            });
            expect(await drained()).toEqual([`WORK_ITEM_UPDATED ${made.id}:v1`, `WORK_ITEM_UPDATED ${made.id}:v1:2`]);
        });
    });

    describe('every kind of change', () => {
        it("an item's own changes, one at a time", async () => {
            const owner = as('owner');
            const [made, other] = [await item(), await item('Other')];
            await listen('WORK_ITEM_STATE_CHANGED', 'WORK_ITEM_ASSIGNED', 'WORK_ITEM_WAITING_ON_CHANGED', 'WORK_ITEM_MOVED', 'WORK_ITEM_RELATION_ADDED', 'WORK_ITEM_RELATION_REMOVED', 'WORK_ITEM_DELETED', 'WORK_ITEM_RESTORED', 'COMMENT_ADDED');
            const id = made.id;
            await assignWorkItem(owner, id, { assigneeId: users.mate! });
            await setWorkItemWaitingOn(owner, id, { userId: users.owner! });
            await setWorkItemState(owner, id, { stateId: states.STARTED! });
            await reparentWorkItem(owner, id, { parentId: other.id });
            await reparentWorkItem(owner, id, { parentId: null });
            expect(await drained()).toEqual([`WORK_ITEM_ASSIGNED ${id}:v2`, `WORK_ITEM_WAITING_ON_CHANGED ${id}:v3`, `WORK_ITEM_STATE_CHANGED ${id}:v4`, `WORK_ITEM_MOVED ${id}:v5`, `WORK_ITEM_MOVED ${id}:v6`]);
            const relation = await addWorkItemRelation(owner, id, { type: 'BLOCKS', toId: other.id });
            await removeWorkItemRelation(owner, other.id, relation.id);
            const comment = await addComment(owner, id, { body: 'Look at this' });
            expect((await drained()).sort()).toEqual(
                [`WORK_ITEM_RELATION_ADDED ${id}:relation:${relation.id}:added`, `WORK_ITEM_RELATION_ADDED ${other.id}:relation:${relation.id}:added`, `WORK_ITEM_RELATION_REMOVED ${other.id}:relation:${relation.id}:removed`, `COMMENT_ADDED ${comment.id}`].sort(),
            );
            const { deletionId } = await deleteWorkItem(owner, id);
            await restoreWorkItem(owner, id);
            const moved = await moveWorkItemToProject(owner, id, { projectId: otherProjectId });
            const last = await events();
            expect(last.map((e) => `${e.event} ${e.stableKey}`)).toEqual([`WORK_ITEM_DELETED ${id}:deleted:${deletionId}`, `WORK_ITEM_RESTORED ${id}:restored:${deletionId}`, `WORK_ITEM_MOVED ${id}:moved:${moved.toKey}`]);
            expect(last[2]).toMatchObject({ projectId: otherProjectId, dataJson: { fromProjectId: projectId, toProjectId: otherProjectId } });
        });

        it('the bulk verbs, a duplicate, and a deleted state, each item its own event', async () => {
            const owner = as('owner');
            const [one, two] = [await item('One'), await item('Two')];
            const ids = [one.id, two.id].sort();
            await listen('WORK_ITEM_STATE_CHANGED', 'WORK_ITEM_ASSIGNED', 'WORK_ITEM_UPDATED', 'WORK_ITEM_DELETED');
            await bulkAssignWorkItems(owner, { workItemIds: ids, assigneeId: users.mate! });
            await bulkSetWorkItemDueDate(owner, { workItemIds: ids, dueDate: day(9) });
            const parked = await createWorkflowState(owner, teamId, { name: 'Parked', category: 'STARTED' });
            await bulkSetWorkItemState(owner, { workItemIds: ids, stateId: parked.id });
            expect(await drained()).toEqual([...ids.map((i) => `WORK_ITEM_ASSIGNED ${i}:v2`), ...ids.map((i) => `WORK_ITEM_UPDATED ${i}:v3`), ...ids.map((i) => `WORK_ITEM_STATE_CHANGED ${i}:v4`)]);
            await deleteWorkflowState(owner, teamId, parked.id, { moveToStateId: states.STARTED! });
            expect(await drained()).toEqual(ids.map((i) => `WORK_ITEM_STATE_CHANGED ${i}:v5`));
            await addWorkItemRelation(owner, one.id, { type: 'DUPLICATES', toId: two.id });
            expect(await drained()).toEqual([`WORK_ITEM_STATE_CHANGED ${one.id}:v6`]);
            const { deletionId } = await bulkDeleteWorkItems(owner, ids);
            expect(await drained()).toEqual(ids.map((i) => `WORK_ITEM_DELETED ${i}:deleted:${deletionId}`));
        });

        it("a cycle's and a milestone's own deletion, and the nightly rollover", async () => {
            const owner = as('owner');
            const [live, gone] = [await item('Live'), await item('Gone')];
            await listen('WORK_ITEM_CYCLE_CHANGED', 'WORK_ITEM_MILESTONE_CHANGED', 'CYCLE_COMPLETED');
            const cycle = await createCycle(owner, { teamId, startsOn: day(20), endsOn: day(30) });
            const milestone = await createMilestone(owner, projectId, { name: 'Launch' });
            for (const w of [live, gone]) {
                await setWorkItemCycle(owner, w.id, { cycleId: cycle.id });
                await setWorkItemMilestone(owner, w.id, { milestoneId: milestone.id });
            }
            await deleteWorkItem(owner, gone.id);
            expect((await drained()).length).toBe(4);
            await deleteCycle(owner, cycle.id);
            await deleteMilestone(owner, projectId, milestone.id);
            // The deleted item leaves both as well, without an event.
            const version = await versionOf(live.id);
            expect((await drained()).map((e) => e.split(' ')[0] + (e.includes(live.id) ? '' : '!'))).toEqual(['WORK_ITEM_CYCLE_CHANGED', 'WORK_ITEM_MILESTONE_CHANGED']);
            const ended = await prisma.cycle.create({ data: { tenantId: A, teamId, number: 900, startsOn: new Date(`${day(-20)}T00:00:00Z`), endsOn: new Date(`${day(-5)}T00:00:00Z`) } });
            await prisma.workItem.update({ where: { id: live.id }, data: { cycleId: ended.id } });
            await rolloverWorkspaceCycles(await buildTenantSystemJobContext({ tenantId: A, job: 'pm-cycle-rollover' }));
            const rolled = await events();
            expect(rolled.map((e) => `${e.event} ${e.stableKey}`)).toEqual([`CYCLE_COMPLETED ${ended.id}:completed`, `WORK_ITEM_CYCLE_CHANGED ${live.id}:v${version + 1}`]);
            expect(rolled.map((e) => [e.projectId, e.actorType])).toEqual([[null, 'JOB'], [projectId, 'JOB']]);
        });

        it("a page's changes, in the workspace's tree and a project's", async () => {
            const owner = as('owner');
            await listen('PAGE_CREATED', 'PAGE_RENAMED', 'PAGE_MOVED', 'PAGE_DELETED', 'PAGE_RESTORED', 'PAGE_COMMENT_ADDED');
            const page = await createPage(owner, { projectId: null, title: 'Runbook' });
            await renamePage(owner, page.id, 'Handbook', page.version);
            await movePage(owner, page.id, { projectId, parentId: null });
            const comment = await addPageComment(owner, page.id, { body: 'Nice' });
            const { deletionId } = await deletePage(owner, page.id);
            await restorePage(owner, page.id);
            const rows = await events();
            expect(rows.map((e) => e.event)).toEqual(['PAGE_CREATED', 'PAGE_RENAMED', 'PAGE_MOVED', 'PAGE_COMMENT_ADDED', 'PAGE_DELETED', 'PAGE_RESTORED']);
            expect(rows.map((e) => e.projectId)).toEqual([null, null, projectId, projectId, projectId, projectId]);
            expect(rows[2]!.dataJson).toEqual({ projectId, kind: 'TEXT', parentId: null, fromProjectId: null });
            expect(rows[3]).toMatchObject({ entityType: 'Page', entityId: page.id, stableKey: `${comment.id}:added` });
            expect(rows[4]!.stableKey).toBe(`${page.id}:deleted:${deletionId}`);
        });
    });

    describe("a member's removal", () => {
        type Step = { name: string; memberIds: string[] };
        let seq = 0;

        /** A member who may review, and leaves. */
        async function leaver() {
            seq += 1;
            const key = `leaver${seq}`;
            const email = `pm-ae-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
            const membership = await prisma.tenantMembership.create({ data: { tenantId: A, userId: users[key]!, role: 'EDITOR' } });
            await prisma.tenantModuleRole.create({ data: { tenantId: A, userId: users[key]!, module: 'PM', role: 'MEMBER' } });
            return { userId: users[key]!, membershipId: membership.id };
        }
        const live = async (id: string) => (await getWorkItemReview(as('owner'), id)).rounds[0]!;
        /** An item of the owner's, sent for review through these steps, the first signed off by `mate`. */
        async function reviewed(...steps: Step[]) {
            const { id } = await item('Reviewed', { assigneeId: users.owner });
            await setWorkItemReviewSteps(as('owner'), id, { steps: steps.map((s) => ({ mode: 'ALL' as const, dueInWorkingDays: 2, recipientListIds: [], ...s })) });
            await sendWorkItemReview(as('owner'), id);
            await respondToReviewStep(as('mate'), id, (await live(id)).steps[0]!.id, { outcome: 'SIGNED_OFF' });
            return id;
        }
        /** Forget what the setup said and rang, so what follows is the removal's alone. */
        async function forget() {
            await prisma.automationEvent.deleteMany({ where: { tenantId: A } });
            await prisma.notification.deleteMany({ where: { tenantId: A } });
            mockNotices.length = 0;
        }
        const rung = async () =>
            (await prisma.notification.findMany({ where: { tenantId: A }, orderBy: [{ type: 'asc' }, { userId: 'asc' }] })).map((n) => [Object.keys(users).find((k) => users[k] === n.userId), n.type]);
        /** Removed by an admin who is not one of the item's people. */
        const remove = (membershipId: string, heldModules: GrantedModuleId[] = ['PM']) => removeTenantMember(as('remover', A, heldModules), { membershipId });

        beforeAll(async () => {
            const email = `pm-ae-remover-${SUITE}@example.com`;
            users.remover = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
            await prisma.tenantMembership.create({ data: { tenantId: A, userId: users.remover, role: 'OWNER' } });
            await listen('REVIEW_ROUND_COMPLETED');
        });

        it('that leaves a round with everyone signed off completes it: the rules hear, its owner is rung and open pages are told', async () => {
            const gone = await leaver();
            const id = await reviewed({ name: 'Peers', memberIds: [users.mate!, gone.userId] });
            const round = await live(id);
            expect(round.status).toBe('OPEN');
            await forget();
            await remove(gone.membershipId);
            expect((await live(id)).status).toBe('COMPLETED');
            const heard = await events();
            expect(heard.map((e) => [e.event, e.entityId, e.stableKey, e.actorUserId])).toEqual([['REVIEW_ROUND_COMPLETED', round.id, `${round.id}:COMPLETED`, users.remover]]);
            expect(heard[0]!.dataJson).toEqual({ projectId, workItemId: id, roundNumber: 1 });
            expect(await rung()).toEqual([['owner', 'PM_WORK_ITEM_REVIEW_COMPLETED']]);
            expect(mockNotices).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'workItemPart', id, part: 'review' }), { kind: 'access', userId: gone.userId }]));
        });

        it('that completes a step opens the next, whose reviewers are asked; the items they had are read again', async () => {
            const gone = await leaver();
            const id = await reviewed({ name: 'Peers', memberIds: [users.mate!, gone.userId] }, { name: 'Lead', memberIds: [users.mate!] });
            const theirs = await item('Theirs', { assigneeId: gone.userId });
            await forget();
            await remove(gone.membershipId);
            const round = await live(id);
            expect([round.status, ...round.steps.map((s) => s.status)]).toEqual(['OPEN', 'COMPLETED', 'OPEN']);
            expect(await events()).toEqual([]);
            expect(await rung()).toEqual([['mate', 'PM_WORK_ITEM_REVIEW_REQUESTED']]);
            expect(mockNotices).toContainEqual({ kind: 'workItem', op: 'upsert', id: theirs.id, projectId, version: 2 });
        });

        it('that rolls back leaves the round as it was, with no event, no bell and no notice', async () => {
            const gone = await leaver();
            const id = await reviewed({ name: 'Peers', memberIds: [users.mate!, gone.userId] });
            // A row outside the module that still names them refuses the delete, after both passes.
            const table = `"public"."pm_ae_keeps_${SUITE}"`;
            await prisma.$executeRawUnsafe(`CREATE TABLE ${table} ("membershipId" TEXT REFERENCES "public"."TenantMembership"("id"))`);
            try {
                await prisma.$executeRawUnsafe(`INSERT INTO ${table} VALUES ($1)`, gone.membershipId);
                await forget();
                await expect(remove(gone.membershipId)).rejects.toThrow();
            } finally {
                await prisma.$executeRawUnsafe(`DROP TABLE ${table}`);
            }
            expect((await live(id)).status).toBe('OPEN');
            expect([await events(), await rung(), mockNotices]).toEqual([[], [], []]);
        });

        it('from a workspace that no longer holds the module still completes the round, and tells nobody', async () => {
            const gone = await leaver();
            const id = await reviewed({ name: 'Peers', memberIds: [users.mate!, gone.userId] });
            await forget();
            await remove(gone.membershipId, []);
            expect((await live(id)).status).toBe('COMPLETED');
            expect([await events(), await rung()]).toEqual([[], []]);
        });
    });

    describe('what the database holds by itself', () => {
        it('a rule: its name, configuration, hold and ranges', async () => {
            await listen();
            const base = (await rule('WORK_ITEM_CREATED')).id;
            const set = (data: Prisma.PmAutomationRuleUncheckedUpdateInput) => refusal(prisma.pmAutomationRule.update({ where: { id: base }, data }));
            const refused = [
                [await set({ name: '' }), 'name_length'],
                [await set({ triggerEvent: 'not an event' }), 'trigger_event_shape'],
                [await refusal(prisma.$executeRawUnsafe(`UPDATE "pm"."PmAutomationRule" SET "actionConfigJson" = '{"text":"hello"}' WHERE "id" = $1`, base)), 'config_ciphertext'],
                [await set({ heldAt: new Date() }), 'hold_both_or_neither'],
                [await set({ nextRuleDelayMinutes: 10_081 }), 'next_delay_range'],
                [await set({ timeoutMinutes: 0 }), 'timeout_range'],
                [await set({ consecutiveFailures: -1 }), 'failures_nonnegative'],
                [await set({ nextRuleId: base }), 'not_own_next'],
                [await set({ elseRuleId: base }), 'not_own_else'],
                [await set({ status: 'ARCHIVED' }), 'archived_is_deleted'],
            ];
            expect(refused.filter(([message, name]) => !message!.includes(`PmAutomationRule_${name}`))).toEqual([]);
        });

        it("a Next rule's removal clears the link and leaves the rule in its workspace", async () => {
            await listen();
            const next = await rule('WORK_ITEM_CREATED');
            const first = await rule('WORK_ITEM_CREATED', { nextRuleId: next.id, elseRuleId: next.id });
            await prisma.pmAutomationRule.delete({ where: { id: next.id } });
            expect(await prisma.pmAutomationRule.findUnique({ where: { id: first.id }, select: { tenantId: true, nextRuleId: true, elseRuleId: true } })).toEqual({ tenantId: A, nextRuleId: null, elseRuleId: null });
        });

        it('an event: its cascade whole or absent, and a reason whenever it was given up', async () => {
            const base = { tenantId: A, event: 'WORK_ITEM_UPDATED', entityType: 'WorkItem', entityId: 'w', stableKey: 'w:v1', actorType: 'USER', dataJson: {} };
            const add = (over: Partial<Prisma.AutomationEventUncheckedCreateInput>) => refusal(prisma.automationEvent.create({ data: { ...base, ...over } }));
            const refused = [
                [await add({ depth: 1 }), 'cascade_whole'],
                [await add({ rootExecutionId: 'r', sourceExecutionId: 's', depth: 7 }), 'cascade_whole'],
                [await add({ gaveUpAt: new Date() }), 'gave_up_says_why'],
                [await add({ dataJson: [] }), 'data_object'],
                [await add({ stableKey: '' }), 'stable_key_length'],
            ];
            expect(refused.filter(([message, name]) => !message!.includes(`AutomationEvent_${name}`))).toEqual([]);
        });

        it('another workspace, and a context without the module, see neither table; a request never deletes a rule', async () => {
            await listen('WORK_ITEM_CREATED');
            await item();
            const seen = (ctx: ReturnType<typeof as>) => runInTenantContext(ctx, async (db) => [await db.pmAutomationRule.count(), await db.automationEvent.count()]);
            expect(await seen(as('owner'))).toEqual([1, 1]);
            expect(await seen(as('ownerB', B))).toEqual([0, 0]);
            expect(await seen(as('owner', A, []))).toEqual([0, 0]);
            expect(await refusal(runInTenantContext(as('owner'), (db) => db.pmAutomationRule.deleteMany({ where: { tenantId: A } })))).toContain('permission denied');
            expect(await refusal(runInTenantContext(as('ownerB', B), (db) => db.automationEvent.create({ data: { tenantId: A, event: 'WORK_ITEM_UPDATED', entityType: 'WorkItem', entityId: 'w', stableKey: 'w:v1', actorType: 'USER', dataJson: {} } })))).toContain('row-level security');
        });
    });
});
