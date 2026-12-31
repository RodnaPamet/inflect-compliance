/**
 * The automation engine (Islestone module A35b), against a real database:
 *
 *   - what migration `20270121110000_pm_automation_executions` declares that
 *     Prisma cannot: the CHECKs, the grants, and the isolation of its tables;
 *   - a rule acts as the workspace's system user with its action's keys alone,
 *     goes on when whoever made it leaves, and what it did is in the audit
 *     trail as the rule's;
 *   - one event runs a rule once, however often it is handled; a failure of
 *     the engine keeps the event;
 *   - filters, conditions, the Next and Otherwise rules;
 *   - loops end (depth, revisit), an hour's executions are bounded, and a
 *     rule that keeps failing, or names something gone, is put on hold;
 *   - the sweep ends what never ended and queues what waits; the purge.
 *
 * No rule can be made through the app yet, so each is a row here. The queue is
 * an array the tests drain through the module's own job bodies.
 */
import { PrismaClient, type Prisma } from '@prisma/client';
import { randomUUID } from 'crypto';

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { AutomationExecutionRepository } from '@/app-layer/repositories/pm/AutomationExecutionRepository';
import { AutomationRuleRepository } from '@/app-layer/repositories/pm/AutomationRuleRepository';
import { automationContext, automationEngineContext } from '@/app-layer/usecases/pm/automation-context';
import { conditionsToListQuery } from '@/app-layer/usecases/pm/automation-conditions';
import { AUTOMATION_HOLD_AFTER_FAILURES, AUTOMATION_MAX_DEPTH, handleAutomationEvent, runChainedRule } from '@/app-layer/usecases/pm/automation-engine';
import { enqueueAutomationEvents, enqueueChainedRule } from '@/app-layer/usecases/pm/automation-enqueue';
import { purgeWorkspaceAutomation, sweepWorkspaceAutomation } from '@/app-layer/usecases/pm/automation-maintenance';
import { readItemSnapshot } from '@/app-layer/usecases/pm/automation-actions';
import { createLabel } from '@/app-layer/usecases/pm/label';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { assignWorkItem, createWorkItem, deleteWorkItem, setWorkItemState, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { addComment } from '@/app-layer/usecases/pm/work-item-collab';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { listWorkflowStates } from '@/app-layer/usecases/pm/workflow-state';
import { runInTenantContext } from '@/lib/db-context';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { runPmAutomationEventDispatch, runPmAutomationPurge, runPmAutomationRuleChainDispatch, runPmAutomationSweep } from '@/lib/modules/pm/jobs';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import type { AutomationActionConfig } from '@/lib/pm/automation/action-config';
import { encryptField, hashForLookup } from '@/lib/security/encryption';
import { tenantSystemUserId } from '@/lib/tenant-system-user';

import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { dueOf, withKnowledgeOpen } from '../helpers/pm-knowledge-open';
import { DB_AVAILABLE } from './db-helper';

interface Queued {
    name: string;
    data: Record<string, string>;
    opts: { jobId?: string; delay?: number };
}
const mockQueue: Queued[] = [];
let mockQueueDown = false;
jest.mock('@/app-layer/jobs/queue', () => ({
    ...jest.requireActual('@/app-layer/jobs/queue'),
    enqueue: async (name: string, data: Record<string, string>, opts: Queued['opts'] = {}) => {
        if (mockQueueDown) throw new Error('no queue');
        mockQueue.push({ name, data, opts });
        return { id: String(mockQueue.length) };
    },
}));

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-ax-a-${SUITE}`;
const B = `pm-ax-b-${SUITE}`;
const ORG = `pm-ax-org-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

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

describeFn('the automation engine', () => {
    let teamId = '';
    let typeId = '';
    let projectId = '';
    let otherProjectId = '';
    const states: Record<string, string> = {};
    const system = tenantSystemUserId(A);

    const rule = (triggerEvent: string, action: AutomationActionConfig, over: Partial<Prisma.PmAutomationRuleUncheckedCreateInput> = {}) =>
        prisma.pmAutomationRule.create({
            data: {
                tenantId: A,
                name: `On ${triggerEvent}`,
                status: 'ENABLED',
                triggerEvent,
                actionType: action.actionType,
                actionConfigJson: encryptField(JSON.stringify(action.config)),
                createdByUserId: users.owner!,
                updatedByUserId: users.owner!,
                ...over,
            },
        });
    const urgent: AutomationActionConfig = { actionType: 'SET_FIELD', config: { field: 'priority', priority: 'URGENT' } };
    const says = (body: string): AutomationActionConfig => ({ actionType: 'ADD_COMMENT', config: { body } });

    const item = (over: Record<string, unknown> = {}) => createWorkItem(as('owner'), { projectId, typeId, title: 'Fix the gate', ...over });
    const now = (id: string) => prisma.workItem.findUniqueOrThrow({ where: { id } });
    const ruleNow = (id: string) => prisma.pmAutomationRule.findUniqueOrThrow({ where: { id } });
    const executions = (where: Prisma.PmAutomationExecutionWhereInput = {}) => prisma.pmAutomationExecution.findMany({ where: { tenantId: A, ...where }, orderBy: [{ createdAt: 'asc' }, { depth: 'asc' }] });
    const summary = async (where: Prisma.PmAutomationExecutionWhereInput = {}) => (await executions(where)).map((e) => [e.status, e.failureReason, e.depth]);

    /** Run what is queued, and what that queues, until nothing is: at most `most` jobs, so a loop that does not end fails here. */
    async function drain(most = 60): Promise<number> {
        let ran = 0;
        for (let job = mockQueue.shift(); job; job = mockQueue.shift()) {
            if (++ran > most) throw new Error('the queue never emptied');
            if (job.name === 'pm-automation-event-dispatch') await runPmAutomationEventDispatch(job.data as never);
            else if (job.name === 'pm-automation-rule-chain-dispatch') await runPmAutomationRuleChainDispatch(job.data as never);
        }
        return ran;
    }

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const t of [A, B]) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const key of ['owner', 'mate', 'leaver']) {
            const email = `pm-ax-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
            await prisma.tenantMembership.create({ data: { tenantId: A, userId: users[key]!, role: 'OWNER' } });
            await prisma.tenantModuleRole.create({ data: { tenantId: A, userId: users[key]!, module: 'PM', role: 'OWNER' } });
        }
        const owner = as('owner');
        teamId = (await createTeam(owner, { name: 'Core' })).id;
        typeId = (await listWorkItemTypes(owner))[0]!.id;
        projectId = (await createProject(owner, { teamId, name: 'Website', keyPrefix: 'WEB' })).id;
        otherProjectId = (await createProject(owner, { teamId, name: 'Runbooks', keyPrefix: 'RUN' })).id;
        for (const s of await listWorkflowStates(owner, teamId)) states[s.category] ??= s.id;
    });

    beforeEach(async () => {
        mockQueue.length = 0;
        mockQueueDown = false;
        jest.restoreAllMocks();
        const mine = { tenantId: { in: [A, B] } };
        await prisma.pmAutomationRule.deleteMany({ where: mine });
        await prisma.automationEvent.deleteMany({ where: mine });
        await prisma.tenantAutomationUsage.deleteMany({ where: mine });
        await prisma.tenantAutomationSettings.deleteMany({ where: mine });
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

    describe('whom a rule acts as', () => {
        it("the workspace's system user, and the audit trail and the item's own events say it was the rule", async () => {
            const r = await rule('WORK_ITEM_CREATED', urgent);
            await rule('WORK_ITEM_UPDATED', says('unused'), { triggerFilterJson: { logic: 'AND', conditions: [{ field: 'changed', operator: 'contains', value: 'title' }] } });
            const made = await item();
            expect(mockQueue.map((j) => [j.name, j.opts.jobId?.includes(':')])).toEqual([['pm-automation-event-dispatch', false]]);
            await runPmAutomationEventDispatch(mockQueue.shift()!.data as never);

            expect(await now(made.id)).toMatchObject({ priority: 'URGENT', version: 2 });
            const [run] = await executions();
            expect(run).toMatchObject({ ruleId: r.id, ruleVersion: 1, status: 'SUCCEEDED', failureReason: null, triggeredBy: 'EVENT', depth: 0, rootExecutionId: null, entityId: made.id, outcomeJson: { workItemId: made.id, field: 'priority' } });
            expect(JSON.stringify(run)).not.toContain('Fix the gate');

            const [entry] = await prisma.auditLog.findMany({ where: { tenantId: A, action: 'WORK_ITEM_UPDATED', entityId: made.id } });
            expect(entry).toMatchObject({ userId: system, actorType: 'JOB', metadataJson: expect.objectContaining({ via: 'automation', ruleId: r.id, executionId: run!.id }) });
            // The change the rule made is an event of its cascade, one deeper.
            const [caused] = await prisma.automationEvent.findMany({ where: { tenantId: A } });
            expect(caused).toMatchObject({ event: 'WORK_ITEM_UPDATED', actorUserId: system, actorType: 'JOB', rootExecutionId: run!.id, sourceExecutionId: run!.id, depth: 1 });
        });

        it('with its own keys alone: what another action would need is refused, and what only a person may do', async () => {
            const made = await item();
            const ctx = await automationContext(await automationEngineContext(A), [['pm_work_items', 'view'], ['pm_projects', 'view'], ['pm_work_items', 'comment']], { ruleId: 'r', executionId: 'x', rootExecutionId: 'x', depth: 0 });
            expect(ctx).toMatchObject({ userId: system, actorType: 'JOB', role: 'EDITOR', moduleRoles: { PM: 'MEMBER' }, permissions: { canAdmin: false, canExport: false } });
            const held = Object.entries(ctx.appPermissions as unknown as Record<string, Record<string, boolean>>).flatMap(([d, acts]) => Object.keys(acts).filter((a) => acts[a]).map((a) => `${d}.${a}`));
            expect(held.sort()).toEqual(['pm_projects.view', 'pm_work_items.comment', 'pm_work_items.view']);
            await expect(updateWorkItem(ctx, made.id, { priority: 'LOW' })).rejects.toMatchObject({ status: 403 });
            await expect(assignWorkItem(ctx, made.id, { assigneeId: users.mate! })).rejects.toMatchObject({ status: 403 });
            await expect(deleteWorkItem(ctx, made.id)).rejects.toMatchObject({ status: 403 });
            await addComment(ctx, made.id, { body: 'Allowed' });
            const denied = await prisma.auditLog.findMany({ where: { tenantId: A, action: 'AUTHZ_DENIED', userId: system } });
            expect(denied.map((d) => (d.metadataJson as Record<string, unknown>).via)).toEqual(['automation', 'automation', 'automation']);
        });

        it('goes on when whoever made it leaves the workspace', async () => {
            await rule('WORK_ITEM_CREATED', urgent, { createdByUserId: users.leaver!, updatedByUserId: users.leaver! });
            await prisma.tenantModuleRole.deleteMany({ where: { tenantId: A, userId: users.leaver! } });
            await prisma.tenantMembership.updateMany({ where: { tenantId: A, userId: users.leaver! }, data: { status: 'DEACTIVATED' } });
            const made = await item();
            await drain();
            expect((await now(made.id)).priority).toBe('URGENT');
        });
    });

    describe('one event, one effect', () => {
        it('handled twice, or by two workers at once, runs a rule once', async () => {
            await rule('WORK_ITEM_CREATED', says('Seen'));
            const made = await item();
            const { eventId } = mockQueue.shift()!.data;
            const both = await Promise.all([handleAutomationEvent(A, eventId!), handleAutomationEvent(A, eventId!)]);
            expect(both.map((r) => r.outcome).sort()).toEqual(['gone', 'handled']);
            expect(await prisma.pmComment.count({ where: { workItemId: made.id } })).toBe(1);
            expect(await prisma.automationEvent.count({ where: { tenantId: A } })).toBe(0);
            expect(await handleAutomationEvent(A, eventId!)).toEqual({ outcome: 'gone' });
        });

        it('a failure of the engine half way keeps the event, and the next attempt runs only the rules that had no row', async () => {
            await rule('WORK_ITEM_CREATED', says('First'), { priority: 1 });
            await rule('WORK_ITEM_CREATED', says('Second'));
            const made = await item();
            const { eventId } = mockQueue.shift()!.data;
            const real = AutomationExecutionRepository.insertOnce;
            let calls = 0;
            jest.spyOn(AutomationExecutionRepository, 'insertOnce').mockImplementation((...args) => (++calls === 2 ? Promise.reject(new Error('connection lost')) : real.apply(AutomationExecutionRepository, args)));
            await expect(handleAutomationEvent(A, eventId!)).rejects.toThrow('connection lost');
            expect(await prisma.automationEvent.findUnique({ where: { id: eventId! } })).toMatchObject({ attempts: 1, leaseUntil: null, gaveUpAt: null });

            expect(await handleAutomationEvent(A, eventId!)).toMatchObject({ outcome: 'handled', matched: 2, runs: [{ kind: 'duplicate' }, { kind: 'recorded', status: 'SUCCEEDED' }] });
            expect(await prisma.pmComment.count({ where: { workItemId: made.id } })).toBe(2);
        });

        it('one nobody handled for a day, or handled ten times in vain, is given up and says why', async () => {
            await rule('WORK_ITEM_CREATED', urgent);
            const [old, tried] = [await item(), await item()];
            const [oldEvent, triedEvent] = mockQueue.splice(0).map((j) => j.data.eventId!);
            expect(await handleAutomationEvent(A, oldEvent!, () => new Date(Date.now() + DAY + MINUTE))).toEqual({ outcome: 'given_up', reason: 'EVENT_TOO_OLD' });
            await prisma.automationEvent.update({ where: { id: triedEvent! }, data: { attempts: 10 } });
            expect(await handleAutomationEvent(A, triedEvent!)).toEqual({ outcome: 'given_up', reason: 'HANDLING_FAILED' });
            const kept = await prisma.automationEvent.findMany({ where: { tenantId: A, gaveUpAt: { not: null } } });
            expect(kept.map((e) => e.failureReason).sort()).toEqual(['EVENT_TOO_OLD', 'HANDLING_FAILED']);
            expect([(await now(old.id)).priority, (await now(tried.id)).priority]).toEqual(['NONE', 'NONE']);
            expect(await handleAutomationEvent(A, oldEvent!)).toEqual({ outcome: 'gone' });
        });

        it('a queue that is down loses no event, and the change stands', async () => {
            await rule('WORK_ITEM_CREATED', urgent);
            mockQueueDown = true;
            const made = await item();
            expect(await enqueueAutomationEvents(A, [{ id: 'x', dueAt: null }])).toBe(0);
            await enqueueChainedRule(A, 'r', 'x', 'next', 0);
            mockQueueDown = false;
            const sweep = await runPmAutomationSweep({ tenantId: A });
            expect(sweep).toEqual({ recurringFired: 0, recurringSkipped: 0, recurringFailed: 0, timedOut: 0, neverStarted: 0, queued: 0, notQueued: 0 });
            // Two minutes on, nobody holds it: the sweep queues it, once in a quarter of an hour.
            const ctx = await buildTenantSystemJobContext({ tenantId: A, job: 'test' });
            expect(await sweepWorkspaceAutomation(ctx, new Date(Date.now() + 3 * MINUTE))).toMatchObject({ queued: 1, notQueued: 0 });
            expect(mockQueue[0]!.opts.jobId).toContain(mockQueue[0]!.data.eventId!);
            await drain();
            expect((await now(made.id)).priority).toBe('URGENT');
        });
    });

    describe('which rules run', () => {
        it('a filter that does not match writes nothing, and the more urgent rule runs first', async () => {
            const filter = (value: string) => ({ logic: 'AND', conditions: [{ field: 'priority', operator: 'eq', value }] });
            await rule('WORK_ITEM_CREATED', says('Low only'), { triggerFilterJson: filter('LOW') });
            const second = await rule('WORK_ITEM_CREATED', says('Second'), { triggerFilterJson: filter('HIGH') });
            const first = await rule('WORK_ITEM_CREATED', says('First'), { priority: 5 });
            await item({ priority: 'HIGH' });
            await drain();
            expect((await executions()).map((e) => e.ruleId)).toEqual([first.id, second.id]);
        });

        it("conditions are the list's, over the item as it is now; when they fail the Otherwise rule runs on the same event", async () => {
            const otherwise = await rule('WORK_ITEM_DELETED', says('Nobody has {key}, "{title}", in {state}'));
            const r = await rule('WORK_ITEM_CREATED', urgent, { conditionJson: { assigneeId: [users.mate!], stateCategory: ['UNSTARTED', 'STARTED'] }, elseRuleId: otherwise.id });
            const [taken, free] = [await item({ assigneeId: users.mate! }), await item()];
            await drain();
            expect((await now(taken.id)).priority).toBe('URGENT');
            const [refusedRun] = await executions({ entityId: free.id, ruleId: r.id });
            expect(refusedRun).toMatchObject({ status: 'SKIPPED', failureReason: 'CONDITIONS_NOT_MET' });
            const [followed] = await executions({ entityId: free.id, ruleId: otherwise.id });
            expect(followed).toMatchObject({ status: 'SUCCEEDED', triggeredBy: 'NEXT_RULE', depth: 1, rootExecutionId: refusedRun!.id, sourceExecutionId: refusedRun!.id });
            const { key } = (await readItemSnapshot(as('owner'), free.id))!;
            const comments = await runInTenantContext(as('owner'), (db) => db.pmComment.findMany({ where: { workItemId: free.id } }));
            expect(comments.map((c) => [c.body, c.authorUserId])).toEqual([[expect.stringContaining(`Nobody has ${key}, "Fix the gate", in `), system]]);
            expect(conditionsToListQuery({ due: ['overdue', 'today'], labelId: ['a', 'b'], 'cf.f1': ['x'] })).toEqual({ due: 'overdue', labelId: 'a,b', customFields: { f1: 'x' } });
        });

        it('a Next rule runs after a success, after its delay, once, and never for another project', async () => {
            const next = await rule('WORK_ITEM_DELETED', says('Then'));
            const first = await rule('WORK_ITEM_CREATED', urgent, { nextRuleId: next.id, nextRuleDelayMinutes: 5 });
            const made = await item();
            await runPmAutomationEventDispatch(mockQueue.shift()!.data as never);
            const [job] = mockQueue;
            expect([job!.name, job!.opts.delay]).toEqual(['pm-automation-rule-chain-dispatch', 5 * MINUTE]);
            await drain();
            expect(await runChainedRule(job!.data as never)).toEqual({ kind: 'duplicate' });
            expect(await prisma.pmComment.count({ where: { workItemId: made.id } })).toBe(1);

            const elsewhere = await rule('WORK_ITEM_DELETED', says('Then'), { projectId: otherProjectId });
            await prisma.pmAutomationRule.update({ where: { id: first.id }, data: { nextRuleId: elsewhere.id } });
            await item();
            await drain();
            expect(await summary({ ruleId: elsewhere.id })).toEqual([['SKIPPED', 'OUT_OF_SCOPE', 1]]);
            await prisma.pmAutomationRule.update({ where: { id: elsewhere.id }, data: { status: 'DISABLED' } });
            const [source] = await executions({ ruleId: first.id });
            expect(await runChainedRule({ tenantId: A, ruleId: elsewhere.id, sourceExecutionId: source!.id, branch: 'otherwise' })).toBeNull();
        });
    });

    describe('what a rule does', () => {
        it('assigns, moves, labels and comments through the usecases a person would call, mentioning nobody', async () => {
            const label = await createLabel(as('owner'), { name: 'Triaged' });
            await rule('WORK_ITEM_CREATED', { actionType: 'ASSIGN', config: { assignee: { kind: 'creator' } } }, { priority: 5 });
            await rule('WORK_ITEM_CREATED', { actionType: 'SET_FIELD', config: { field: 'state', stateId: states.STARTED! } }, { priority: 4 });
            await rule('WORK_ITEM_CREATED', { actionType: 'SET_FIELD', config: { field: 'labels', add: [label.id], remove: ['not-on-it'] } }, { priority: 3 });
            await rule('WORK_ITEM_CREATED', { actionType: 'SET_FIELD', config: { field: 'dueDate', value: { offsetDays: 3 } } }, { priority: 2 });
            await rule('WORK_ITEM_CREATED', says(`@[Mate](${users.mate!}) look`), { priority: 1 });
            const made = await item();
            await drain();
            expect(await summary()).toEqual(Array.from({ length: 5 }, () => ['SUCCEEDED', null, 0]));
            const after = await now(made.id);
            expect(after).toMatchObject({ assigneeId: users.owner!, stateId: states.STARTED! });
            expect(Math.round((after.dueDate!.getTime() - Date.now()) / DAY)).toBeGreaterThanOrEqual(2);
            expect(await prisma.workItemLabel.count({ where: { workItemId: made.id, labelId: label.id } })).toBe(1);
            expect(await prisma.mention.count({ where: { workItemId: made.id } })).toBe(0);
        });

        it('makes one item per source while it is open, a sub-item when asked, and another once it is done', async () => {
            const r = await rule('WORK_ITEM_UPDATED', { actionType: 'CREATE_WORK_ITEM', config: { projectId, typeId, title: 'Follow up {key}: {title}', dueInDays: 1, asSubItem: true } });
            const made = await item({ title: 'Say {state}' });
            const change = async (priority: 'LOW' | 'HIGH' | 'MEDIUM') => {
                await updateWorkItem(as('owner'), made.id, { priority });
                await drain();
            };
            await withKnowledgeOpen(() => change('LOW'));
            const { key } = (await readItemSnapshot(as('owner'), made.id))!;
            const [follow] = await prisma.workItem.findMany({ where: { tenantId: A, parentId: made.id } });
            // A title that holds a placeholder's words is not read as one.
            expect(follow).toMatchObject({ title: `Follow up ${key}: Say {state}`, createdByUserId: system });
            // What a rule writes is due in the knowledge index like anybody's (6.5b2).
            expect(await dueOf(prisma, follow!.id)).toEqual([follow!.id]);
            await change('HIGH');
            expect(await summary({ ruleId: r.id })).toEqual([['SUCCEEDED', null, 0], ['SKIPPED', 'OPEN_ITEM_EXISTS', 0]]);
            await setWorkItemState(as('owner'), follow!.id, { stateId: states.DONE! });
            await change('MEDIUM');
            expect(await prisma.workItem.count({ where: { tenantId: A, parentId: made.id } })).toBe(2);
        });

        it('what takes the title of an item from outside is from outside too (6.3e2)', async () => {
            const follow = (title: string) => rule('WORK_ITEM_UPDATED', { actionType: 'CREATE_WORK_ITEM', config: { projectId, typeId, title, dueInDays: 1, asSubItem: true } });
            await follow('Read {title}');
            await follow('Look at {key}');
            const beneath = async (over: Prisma.WorkItemUncheckedUpdateInput) => {
                const made = await item({ title: 'the letter' });
                await prisma.workItem.update({ where: { id: made.id }, data: over });
                await updateWorkItem(as('owner'), made.id, { priority: 'LOW' });
                await drain();
                const found = await prisma.workItem.findMany({ where: { tenantId: A, parentId: made.id }, select: { title: true, fromOutside: true } });
                return new Map(found.map((f) => [f.title.startsWith('Read') ? f.title : 'by key', f.fromOutside]));
            };
            expect(await beneath({ fromOutside: true })).toEqual(new Map([['Read the letter', true], ['by key', false]]));
            expect(await beneath({})).toEqual(new Map([['Read the letter', false], ['by key', false]]));
        });

        it('a change that raced it is tried once more on the version it lost to', async () => {
            await rule('WORK_ITEM_CREATED', urgent);
            const made = await item();
            const { WorkItemRepository } = jest.requireActual<typeof import('@/app-layer/repositories/pm/WorkItemRepository')>('@/app-layer/repositories/pm/WorkItemRepository');
            const real = WorkItemRepository.automationSnapshot;
            const read = jest.spyOn(WorkItemRepository, 'automationSnapshot').mockImplementationOnce(async (...args) => {
                const row = await real.apply(WorkItemRepository, args);
                return row && { ...row, version: row.version + 7 };
            });
            await runPmAutomationEventDispatch(mockQueue.shift()!.data as never);
            expect(read).toHaveBeenCalledTimes(2);
            expect(await summary()).toEqual([['SUCCEEDED', null, 0]]);
            expect((await now(made.id)).priority).toBe('URGENT');
        });
    });

    describe('a rule that cannot go on stops, and says why', () => {
        it('rules that answer each other end: the same rule for the same item in one cascade is refused', async () => {
            const label = await createLabel(as('owner'), { name: `Loop ${SUITE}` });
            const add = await rule('WORK_ITEM_UPDATED', { actionType: 'SET_FIELD', config: { field: 'labels', add: [label.id], remove: [] } });
            await rule('WORK_ITEM_LABELS_CHANGED', urgent);
            const made = await item();
            await updateWorkItem(as('owner'), made.id, { title: 'Fix the other gate' }, 1);
            await drain();
            expect(await summary({ ruleId: add.id })).toEqual([['SUCCEEDED', null, 0], ['SKIPPED', 'REVISIT', 2]]);
        });

        it('a cascade that reaches a new item each time ends at the depth', async () => {
            const r = await rule('WORK_ITEM_CREATED', { actionType: 'CREATE_WORK_ITEM', config: { projectId, typeId, title: 'One more' } });
            await item();
            expect(await drain()).toBe(AUTOMATION_MAX_DEPTH + 2);
            expect((await summary({ ruleId: r.id })).at(-1)).toEqual(['SKIPPED', 'DEPTH_LIMIT', AUTOMATION_MAX_DEPTH + 1]);
            expect(await executions({ status: 'SUCCEEDED' })).toHaveLength(AUTOMATION_MAX_DEPTH + 1);
        });

        it("an hour holds the rule's limit and the workspace's, and neither takes the other's room", async () => {
            const [one, two] = [await rule('WORK_ITEM_CREATED', says('One'), { priority: 1 }), await rule('WORK_ITEM_CREATED', says('Two'))];
            await prisma.tenantAutomationSettings.create({ data: { tenantId: A, workspaceHourlyLimit: 3, ruleHourlyLimit: 2 } });
            for (let i = 0; i < 3; i++) await item();
            await drain();
            expect(await summary({ ruleId: one.id })).toEqual([['SUCCEEDED', null, 0], ['SUCCEEDED', null, 0], ['SKIPPED', 'LIMIT_REACHED', 0]]);
            expect(await summary({ ruleId: two.id })).toEqual([['SUCCEEDED', null, 0], ['SKIPPED', 'LIMIT_REACHED', 0], ['SKIPPED', 'LIMIT_REACHED', 0]]);
            const counts = await prisma.tenantAutomationUsage.findMany({ where: { tenantId: A }, orderBy: { executionCount: 'desc' } });
            expect(counts.map((c) => [c.scope, c.executionCount])).toEqual([['workspace', 3], [`rule:${one.id}`, 2], [`rule:${two.id}`, 1]]);
        });

        it('something it names that is gone puts it on hold at once; the hold is audited, told to open pages and never runs', async () => {
            const r = await rule('WORK_ITEM_CREATED', { actionType: 'SET_FIELD', config: { field: 'state', stateId: 'gone' } });
            await item();
            await drain();
            expect(await executions()).toEqual([expect.objectContaining({ status: 'FAILED', failureReason: 'SETTING_GONE', failureDetail: 'Workflow state not found' })]);
            expect(await ruleNow(r.id)).toMatchObject({ status: 'ENABLED', holdReason: 'SETTING_GONE', consecutiveFailures: 1, version: 2 });
            const [held] = await prisma.auditLog.findMany({ where: { tenantId: A, action: 'AUTOMATION_RULE_HELD', entityId: r.id } });
            expect(held).toMatchObject({ userId: system, actorType: 'JOB', entity: 'PmAutomationRule' });
            await item();
            expect(mockQueue).toEqual([]);
        });

        it('ten failures in a row put it on hold, and a success starts the row again', async () => {
            const refusedByUsecase: AutomationActionConfig = { actionType: 'SET_FIELD', config: { field: 'startDate', value: { date: '2027-05-02' } } };
            const r = await rule('WORK_ITEM_CREATED', refusedByUsecase, { consecutiveFailures: AUTOMATION_HOLD_AFTER_FAILURES - 2 });
            await item({ dueDate: '2027-05-01' });
            await drain();
            expect(await ruleNow(r.id)).toMatchObject({ heldAt: null, consecutiveFailures: AUTOMATION_HOLD_AFTER_FAILURES - 1 });
            await item({ dueDate: '2027-06-01' });
            await drain();
            expect((await ruleNow(r.id)).consecutiveFailures).toBe(0);
            await prisma.pmAutomationRule.update({ where: { id: r.id }, data: { consecutiveFailures: AUTOMATION_HOLD_AFTER_FAILURES - 1 } });
            await item({ dueDate: '2027-05-01' });
            await drain();
            expect((await executions()).map((e) => e.failureReason)).toEqual(['START_AFTER_DUE', null, 'START_AFTER_DUE']);
            expect(await ruleNow(r.id)).toMatchObject({ holdReason: 'REPEATED_FAILURES' });
        });

        it("its project archived puts it on hold; an item gone meanwhile is only that event's end", async () => {
            const project = await createProject(as('owner'), { teamId, name: 'Old site', keyPrefix: 'OLD' });
            const own = await rule('WORK_ITEM_CREATED', urgent, { projectId: project.id });
            const wide = await rule('WORK_ITEM_CREATED', says('Hello'));
            await item({ projectId: project.id });
            const gone = await item();
            await setProjectArchived(as('owner'), project.id, true);
            await deleteWorkItem(as('owner'), gone.id);
            await drain();
            expect(await summary({ ruleId: own.id })).toEqual([['SKIPPED', 'PROJECT_ARCHIVED', 0]]);
            expect(await ruleNow(own.id)).toMatchObject({ holdReason: 'PROJECT_ARCHIVED' });
            expect((await summary({ ruleId: wide.id })).map(([, reason]) => reason).sort()).toEqual(['ITEM_GONE', 'PROJECT_ARCHIVED']);
            expect(await ruleNow(wide.id)).toMatchObject({ heldAt: null, consecutiveFailures: 0 });
        });

        it("a project's rule makes nothing in another project", async () => {
            const r = await rule('WORK_ITEM_CREATED', { actionType: 'CREATE_WORK_ITEM', config: { projectId: otherProjectId, typeId, title: 'Over there' } }, { projectId });
            await item();
            await drain();
            expect(await summary({ ruleId: r.id })).toEqual([['FAILED', 'OUT_OF_SCOPE', 0]]);
            expect(await prisma.workItem.count({ where: { tenantId: A, projectId: otherProjectId } })).toBe(0);
        });

        it("a page's event has no item to act on, and may make one, which knows the page as its source", async () => {
            const field = await rule('PAGE_CREATED', urgent);
            const make = await rule('PAGE_CREATED', { actionType: 'CREATE_WORK_ITEM', config: { projectId, typeId, title: 'Review the page {key}' } });
            const event = await prisma.automationEvent.create({ data: { tenantId: A, event: 'PAGE_CREATED', entityType: 'Page', entityId: 'page-1', stableKey: 'page-1', actorType: 'USER', dataJson: {} } });
            expect(await handleAutomationEvent(A, event.id)).toMatchObject({ outcome: 'handled', matched: 2 });
            expect(await summary({ ruleId: field.id })).toEqual([['SKIPPED', 'NO_ITEM', 0]]);
            const [run] = await executions({ ruleId: make.id });
            const made = await prisma.automationCreatedWorkItem.findFirstOrThrow({ where: { tenantId: A, ruleId: make.id } });
            expect([run!.status, made.sourceEntityId, (await now(made.workItemId)).title]).toEqual(['SUCCEEDED', 'page-1', 'Review the page']);
        });

        it('a configuration that does not parse, and conditions that name a goal that is gone', async () => {
            const bad = await rule('WORK_ITEM_CREATED', urgent, { actionConfigJson: encryptField('{"field":"answer"}') });
            const goal = await rule('WORK_ITEM_CREATED', urgent, { conditionJson: { goalId: ['gone'] } });
            await item();
            await drain();
            expect(await summary({ ruleId: bad.id })).toEqual([['FAILED', 'CONFIG_INVALID', 0]]);
            expect(await summary({ ruleId: goal.id })).toEqual([['FAILED', 'SETTING_GONE', 0]]);
            expect(await ruleNow(goal.id)).toMatchObject({ holdReason: 'SETTING_GONE' });
        });
    });

    describe('the sweep and the purge', () => {
        const run = (ruleId: string, over: Partial<Prisma.PmAutomationExecutionUncheckedCreateInput> = {}) =>
            prisma.pmAutomationExecution.create({
                data: { tenantId: A, ruleId, ruleVersion: 1, triggerEvent: 'WORK_ITEM_CREATED', entityType: 'WorkItem', entityId: 'x', idempotencyKey: randomUUID(), triggeredBy: 'EVENT', payloadJson: {}, ...over },
            });

        it('ends what ran past its time and what never started, and leaves the rest', async () => {
            const [slow, quick] = [await rule('WORK_ITEM_CREATED', urgent, { timeoutMinutes: 60 }), await rule('WORK_ITEM_CREATED', urgent)];
            const ago = (minutes: number) => new Date(Date.now() - minutes * MINUTE);
            const running = { status: 'RUNNING' as const, startedAt: ago(20) };
            const [kept, late] = [await run(slow.id, running), await run(quick.id, running)];
            const [fresh, lost] = [await run(quick.id), await run(quick.id, { createdAt: ago(31) })];
            expect(await runPmAutomationSweep({ tenantId: A })).toMatchObject({ timedOut: 1, neverStarted: 1 });
            const ended = await executions();
            const of = (id: string) => ended.find((e) => e.id === id)!;
            expect([of(kept.id).status, of(fresh.id).status]).toEqual(['RUNNING', 'PENDING']);
            expect(of(late.id)).toMatchObject({ status: 'TIMED_OUT', failureReason: 'TIMED_OUT' });
            expect(of(lost.id)).toMatchObject({ status: 'FAILED', failureReason: 'NEVER_STARTED' });
        });

        it('an execution the sweep ended is not overwritten by the one that comes back, and nothing follows it', async () => {
            const next = await rule('WORK_ITEM_DELETED', says('Then'));
            await rule('WORK_ITEM_CREATED', urgent, { nextRuleId: next.id });
            await item();
            const real = AutomationExecutionRepository.settle;
            jest.spyOn(AutomationExecutionRepository, 'settle').mockImplementationOnce(async (db, ctx, id, end, at) => {
                await real.call(AutomationExecutionRepository, db, ctx, id, { status: 'TIMED_OUT', failureReason: 'TIMED_OUT' }, at);
                return real.call(AutomationExecutionRepository, db, ctx, id, end, at);
            });
            await drain();
            expect(await summary()).toEqual([['TIMED_OUT', 'TIMED_OUT', 0]]);
        });

        it('purges executions past 90 days, counts past two days and events given up a week ago, with one counts-only entry', async () => {
            const r = await rule('WORK_ITEM_CREATED', urgent);
            const ago = (days: number) => new Date(Date.now() - days * DAY);
            const done = { status: 'SUCCEEDED' as const, finishedAt: new Date() };
            await run(r.id, { ...done, createdAt: ago(91) });
            const kept = await run(r.id, { ...done, createdAt: ago(89) });
            await prisma.tenantAutomationUsage.createMany({ data: [3, 1].map((d) => ({ tenantId: A, scope: 'workspace', hourStart: ago(d), executionCount: 1 })) });
            const event = (gaveUpAt: Date) => ({ tenantId: A, event: 'WORK_ITEM_CREATED', entityType: 'WorkItem', entityId: 'x', stableKey: 'x', actorType: 'USER', dataJson: {}, gaveUpAt, failureReason: 'HANDLING_FAILED' });
            await prisma.automationEvent.createMany({ data: [event(ago(8)), event(ago(1))] });
            expect(await runPmAutomationPurge({ tenantId: A })).toEqual({ executions: 1, usageRows: 1, events: 1 });
            expect((await executions()).map((e) => e.id)).toEqual([kept.id]);
            const entries = await prisma.auditLog.findMany({ where: { tenantId: A, action: 'AUTOMATION_EXECUTIONS_PURGED' } });
            expect(entries.map((e) => [e.actorType, (e.metadataJson as Record<string, unknown>).executions])).toEqual([['JOB', 1]]);
            const ctx = await buildTenantSystemJobContext({ tenantId: A, job: 'test' });
            expect(await purgeWorkspaceAutomation(ctx)).toEqual({ executions: 0, usageRows: 0, events: 0 });
        });
    });

    describe('what the database holds', () => {
        it('the CHECKs refuse what no engine should write', async () => {
            const r = await rule('WORK_ITEM_CREATED', urgent);
            const base = { tenantId: A, ruleId: r.id, ruleVersion: 1, triggerEvent: 'WORK_ITEM_CREATED', entityType: 'WorkItem', entityId: 'x', triggeredBy: 'EVENT' as const, payloadJson: {} };
            const tryRun = (over: Partial<Prisma.PmAutomationExecutionUncheckedCreateInput>) => refusal(prisma.pmAutomationExecution.create({ data: { ...base, idempotencyKey: randomUUID(), ...over } }));
            const ended = { finishedAt: new Date() };
            const cases: Array<[string, Promise<string>]> = [
                ['PmAutomationExecution_cascade_whole', tryRun({ depth: 1 })],
                ['PmAutomationExecution_cascade_whole', tryRun({ depth: 7, rootExecutionId: 'a', sourceExecutionId: 'a' })],
                ['PmAutomationExecution_trigger_event_shape', tryRun({ triggerEvent: 'nope' })],
                ['PmAutomationExecution_failure_code', tryRun({ status: 'FAILED', failureReason: 'a sentence', ...ended })],
                ['PmAutomationExecution_failure_detail_length', tryRun({ status: 'FAILED', failureReason: 'REFUSED', failureDetail: 'x'.repeat(501), ...ended })],
                ['PmAutomationExecution_stop_says_why', tryRun({ status: 'SKIPPED', ...ended })],
                ['PmAutomationExecution_stop_says_why', tryRun({ status: 'SUCCEEDED', failureReason: 'REFUSED', ...ended })],
                ['PmAutomationExecution_finished_has_end', tryRun({ status: 'SUCCEEDED' })],
                ['PmAutomationExecution_payload_object', tryRun({ payloadJson: [] })],
                ['PmAutomationExecution_manual_names_person', tryRun({ triggeredBy: 'MANUAL' })],
                ['TenantAutomationSettings_workspace_limit_range', refusal(prisma.tenantAutomationSettings.create({ data: { tenantId: B, workspaceHourlyLimit: 5001 } }))],
                ['TenantAutomationSettings_rule_limit_range', refusal(prisma.tenantAutomationSettings.create({ data: { tenantId: B, ruleHourlyLimit: 0 } }))],
                ['TenantAutomationSettings_version_positive', refusal(prisma.tenantAutomationSettings.create({ data: { tenantId: B, version: 0 } }))],
                ['TenantAutomationUsage_scope_shape', refusal(prisma.tenantAutomationUsage.create({ data: { tenantId: B, scope: 'everything', hourStart: new Date() } }))],
                ['TenantAutomationUsage_count_nonnegative', refusal(prisma.tenantAutomationUsage.create({ data: { tenantId: B, scope: 'workspace', hourStart: new Date(), executionCount: -1 } }))],
            ];
            const wrong: string[] = [];
            for (const [constraint, answer] of cases) if (!(await answer).includes(constraint)) wrong.push(`${constraint}: ${await answer}`);
            expect(wrong).toEqual([]);
        });

        it('another workspace, and a context without PM, see and write nothing; a request cannot delete the limits or rewrite what a rule made', async () => {
            const r = await rule('WORK_ITEM_CREATED', urgent);
            const made = await item();
            await drain();
            await prisma.automationCreatedWorkItem.create({ data: { tenantId: A, ruleId: r.id, sourceEntityId: 'x', workItemId: made.id } });
            await prisma.tenantAutomationSettings.create({ data: { tenantId: A } });
            const counts = (ctx: ReturnType<typeof as>) =>
                runInTenantContext(ctx, async (db) => [await db.pmAutomationExecution.count(), await db.automationCreatedWorkItem.count(), await db.tenantAutomationSettings.count(), await db.tenantAutomationUsage.count()]);
            expect(await counts(as('owner'))).toEqual([1, 1, 1, 2]);
            expect(await counts(as('owner', B))).toEqual([0, 0, 0, 0]);
            expect(await counts(as('owner', A, []))).toEqual([0, 0, 0, 0]);
            const foreign = await refusal(runInTenantContext(as('owner', B), (db) => db.tenantAutomationUsage.create({ data: { tenantId: A, scope: 'workspace', hourStart: new Date(0) } })));
            expect(foreign).toContain('row-level security');
            const noDelete = await refusal(runInTenantContext(as('owner'), (db) => db.tenantAutomationSettings.deleteMany({ where: { tenantId: A } })));
            const noUpdate = await refusal(runInTenantContext(as('owner'), (db) => db.automationCreatedWorkItem.updateMany({ where: { tenantId: A }, data: { sourceEntityId: 'y' } })));
            expect([noDelete, noUpdate].filter((m) => !m.includes('permission denied'))).toEqual([]);
            const ctx = await buildTenantSystemJobContext({ tenantId: B, job: 'test' });
            expect(await runInTenantContext(ctx, (db) => AutomationRuleRepository.getById(db, { tenantId: B }, r.id))).toBeNull();
        });
    });
});
