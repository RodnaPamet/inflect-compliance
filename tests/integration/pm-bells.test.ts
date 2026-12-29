/**
 * The PM module's bells (Islestone module A12b), against a real database, as
 * `app_user`: who is rung by each write, with what words, and who is not.
 *
 *   - assigned and waiting on: the person named, never the one who named
 *     themselves, once a day per item; by a create, a single write and a bulk
 *     one; a repeat's nightly copy rings its owner;
 *   - watchers: comments, states (single, bulk, board), dates, waiting on,
 *     parent, project, cycle, milestone and the marked answer, never the
 *     actor, never a title or description edit, never a comment's text; the
 *     same change made twice rings twice;
 *   - recipients checked at write time: a deactivated member, a member with
 *     no role in the module and an archived project's watchers hear nothing;
 *   - a refused or rolled-back write rings nobody, a bell that fails undoes
 *     nothing; a muted type writes no row;
 *   - intake: the notify list's readers but the sender; the wake's snoozer;
 *   - each row is the module's (`sourceModule`), links to its page, and is
 *     pushed to the person's open tabs after the commit with its real id; the
 *     person's open Inbox hears a change notice that names them only (A28b).
 *
 * Islestone's `tests/integration/work-item-notifications.test.ts` and the
 * bells of its `intake.test.ts`, same licensor.
 */
const mockPublish = jest.fn(async (..._args: unknown[]) => true);
jest.mock('@/lib/pm/live/publish', () => ({
    ...jest.requireActual('@/lib/pm/live/publish'),
    publishChangeNotices: (...args: unknown[]) => mockPublish(...args),
}));

import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { DB_AVAILABLE } from './db-helper';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';
import { subscribeToNotifications } from '@/lib/notifications/notification-bus';
import { runInPmContext } from '@/lib/pm/db-context';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import { ringAssigned } from '@/app-layer/usecases/pm/bells';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { addDays, dayKey } from '@/app-layer/domain/pm/cycle';
import { createCycle, cycleToday, setWorkItemCycle } from '@/app-layer/usecases/pm/cycle';
import { createGoal } from '@/app-layer/usecases/pm/goal';
import { createIntakeForm } from '@/app-layer/usecases/pm/intake-form';
import { wakeSnoozedRequests } from '@/app-layer/usecases/pm/intake-jobs';
import { sendIntakeRequest, snoozeIntakeRequest } from '@/app-layer/usecases/pm/intake-request';
import { setProjectIntake } from '@/app-layer/usecases/pm/intake-settings';
import { createMilestone, setWorkItemMilestone } from '@/app-layer/usecases/pm/milestone';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { setWorkItemRecurrence } from '@/app-layer/usecases/pm/recurrence';
import { runWorkspaceRecurrences } from '@/app-layer/usecases/pm/recurrence-run';
import { createTeam, updateTeam } from '@/app-layer/usecases/pm/team';
import { assignWorkItem, createWorkItem, setWorkItemState, setWorkItemWaitingOn, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { clearWorkItemAnswer, markWorkItemAnswer } from '@/app-layer/usecases/pm/work-item-answer';
import { setWorkItemEstimate } from '@/app-layer/usecases/pm/work-item-estimate';
import { setWorkItemGoal } from '@/app-layer/usecases/pm/work-item-goal';
import { bulkAssignWorkItems, bulkSetWorkItemDueDate, bulkSetWorkItemState } from '@/app-layer/usecases/pm/work-item-bulk';
import { addComment, addWatcher } from '@/app-layer/usecases/pm/work-item-collab';
import { moveWorkItemOnBoard, moveWorkItemToProject, reparentWorkItem } from '@/app-layer/usecases/pm/work-item-moves';
import { addQuestionType, listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { listWorkflowStates } from '@/app-layer/usecases/pm/workflow-state';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-bell-a-${SUITE}`;
const ORG = `pm-bell-org-${SUITE}`;
const users: Record<string, string> = {};
const memberships: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;
const SECRET = 'the secret of the comment';

/** A context of `key`, holding `pmRole`'s keys. */
function as(key: string, pmRole = 'MEMBER', inflectRole: Role = 'EDITOR') {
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
const owner = () => as('owner', 'OWNER', 'OWNER');

describeFn('the PM bells', () => {
    let projectId = '';
    let otherProjectId = '';
    let teamId = '';
    let typeId = '';
    let questionTypeId = '';
    let todo: { id: string; name: string };
    let doing: { id: string; name: string };

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = A;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const [key, role] of [['owner', 'OWNER'], ['ana', 'EDITOR'], ['boris', 'EDITOR'], ['viewer', 'READER'], ['paused', 'EDITOR'], ['roleless', 'EDITOR']] as Array<[string, Role]>) {
            const email = `pm-bell-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
            memberships[key] = (await prisma.tenantMembership.create({ data: { tenantId: A, userId: users[key]!, role } })).id;
        }
        teamId = (await createTeam(owner(), { name: 'Core' })).id;
        projectId = (await createProject(owner(), { teamId, name: 'Bells', keyPrefix: 'BEL' })).id;
        otherProjectId = (await createProject(owner(), { teamId, name: 'Other', keyPrefix: 'BEO' })).id;
        const types = await listWorkItemTypes(owner());
        typeId = types[0]!.id;
        questionTypeId = (await addQuestionType(owner())).id;
        const states = await listWorkflowStates(owner(), teamId);
        todo = states.find((s) => s.isDefault)!;
        doing = states.find((s) => s.category === 'STARTED')!;
    });

    afterEach(async () => {
        await prisma.notification.deleteMany({ where: { tenantId: A } });
        await prisma.tenantNotificationSettings.deleteMany({ where: { tenantId: A } });
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A]);
        await prisma.tenant.updateMany({ where: { id: A }, data: { deletedAt: new Date() } });
        await prisma.workItem.updateMany({ where: { tenantId: A }, data: { assigneeId: null, waitingOnUserId: null, cycleId: null, milestoneId: null } });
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

    const newItem = (title: string, extra: Record<string, unknown> = {}, ctx = owner()) => createWorkItem(ctx, { projectId, typeId, title, ...extra });
    /** Every bell, as `who: TYPE message`, in a stable order. */
    const rung = async () => {
        const name = new Map(Object.entries(users).map(([k, id]) => [id, k]));
        const rows = await prisma.notification.findMany({ where: { tenantId: A }, select: { userId: true, type: true, message: true } });
        return rows.map((r) => `${name.get(r.userId)}: ${r.type} ${r.message}`).sort();
    };
    const clear = () => prisma.notification.deleteMany({ where: { tenantId: A } });
    /** An item Ana and Boris watch, with no bell yet. */
    const watchedItem = async (title: string, extra: Record<string, unknown> = {}) => {
        const item = await newItem(title, extra);
        for (const who of ['ana', 'boris']) await addWatcher(owner(), item.id, users[who]!);
        await clear();
        return item;
    };

    describe('assigned and waiting on', () => {
        it('a create rings the assignee and the person waited on, with the module’s row and its page', async () => {
            const item = await newItem('Ship it', { assigneeId: users.ana, waitingOnUserId: users.boris });
            expect(await rung()).toEqual([
                `ana: PM_WORK_ITEM_ASSIGNED ${item.key} "Ship it" is now yours.`,
                `boris: PM_WORK_ITEM_WAITING_ON ${item.key} "Ship it" is waiting on you.`,
            ]);
            const row = await prisma.notification.findFirst({ where: { tenantId: A, userId: users.ana } });
            expect(row).toMatchObject({ sourceModule: 'PM', title: 'You were assigned a work item', linkUrl: `/t/${A}/pm/work-items/${item.key}`, read: false });
            expect(row!.dedupeKey).toBe(`${A}:PM_WORK_ITEM_ASSIGNED:${item.id}:${users.ana}:${new Date().toISOString().slice(0, 10)}`);
        });

        it('never the person who assigned or named themselves', async () => {
            const item = await newItem('Mine', { assigneeId: users.ana, waitingOnUserId: users.ana }, as('ana'));
            await assignWorkItem(as('boris'), item.id, { assigneeId: users.boris! });
            await setWorkItemWaitingOn(as('boris'), item.id, { userId: users.boris! });
            expect(await rung()).toEqual([]);
        });

        it('assigned away and back is one bell a day; an unassign rings nobody', async () => {
            const item = await newItem('Back and forth');
            await assignWorkItem(owner(), item.id, { assigneeId: users.ana! });
            await assignWorkItem(owner(), item.id, { assigneeId: null });
            await assignWorkItem(owner(), item.id, { assigneeId: users.ana! });
            expect(await rung()).toEqual([`ana: PM_WORK_ITEM_ASSIGNED ${item.key} "Back and forth" is now yours.`]);
        });

        it('a bulk assign rings one bell per item it changed', async () => {
            const a = await newItem('One');
            const b = await newItem('Two');
            const held = await newItem('Held already', { assigneeId: users.ana });
            await clear();
            await bulkAssignWorkItems(owner(), { workItemIds: [a.id, b.id, held.id], assigneeId: users.ana! });
            expect(await rung()).toEqual([`ana: PM_WORK_ITEM_ASSIGNED ${a.key} "One" is now yours.`, `ana: PM_WORK_ITEM_ASSIGNED ${b.key} "Two" is now yours.`].sort());
        });

        it('a repeat’s nightly copy rings the owner it is assigned to: a job made it, not they', async () => {
            const today = cycleToday();
            const item = await newItem('Daily', { assigneeId: users.owner, dueDate: dayKey(addDays(today, 1)) });
            await setWorkItemRecurrence(owner(), item.id, { frequency: 'DAILY', interval: 1, weekdays: [], leadDays: 0 });
            await clear();
            const done = await runWorkspaceRecurrences(await buildTenantSystemJobContext({ tenantId: A, job: 'pm-work-item-recurrence' }), addDays(today, 2));
            expect(done.created).toBe(1);
            expect((await rung()).map((r) => r.replace(/BEL-\d+/, 'BEL-n'))).toEqual(['owner: PM_WORK_ITEM_ASSIGNED BEL-n "Daily" is now yours.']);
        });
    });

    describe('watchers', () => {
        it('a comment rings the others, not its writer, and never carries its text', async () => {
            const item = await watchedItem('Discussed');
            await addComment(as('ana'), item.id, { body: SECRET });
            await addComment(as('ana'), item.id, { body: SECRET });
            expect(await rung()).toEqual(Array(2).fill(`boris: PM_WORK_ITEM_WATCH_UPDATE ${item.key} "Discussed": new comment`));
        });

        it('a state change by any path, and the same one made again', async () => {
            const item = await watchedItem('Moving');
            await setWorkItemState(as('ana'), item.id, { stateId: doing.id });
            await bulkSetWorkItemState(as('ana'), { workItemIds: [item.id], stateId: todo.id });
            await moveWorkItemOnBoard(as('ana'), item.id, { stateId: doing.id });
            const said = (from: string, to: string) => `boris: PM_WORK_ITEM_WATCH_UPDATE ${item.key} "Moving": state ${from} → ${to}`;
            expect(await rung()).toEqual([said(todo.name, doing.name), said(doing.name, todo.name), said(todo.name, doing.name)].sort());
        });

        it('new dates in one bell, a title or description edit in none', async () => {
            const item = await watchedItem('Dated', { startDate: '2027-01-01' });
            const after = await updateWorkItem(as('ana'), item.id, { dueDate: '2027-01-31', startDate: null });
            await updateWorkItem(as('ana'), item.id, { dueDate: '2027-01-31' });
            await updateWorkItem(as('ana'), item.id, { title: 'Dated too', description: SECRET }, after.version + 1);
            await bulkSetWorkItemDueDate(as('ana'), { workItemIds: [item.id], dueDate: null });
            expect(await rung()).toEqual(
                [`boris: PM_WORK_ITEM_WATCH_UPDATE ${item.key} "Dated": due date 2027-01-31, start date cleared`, `boris: PM_WORK_ITEM_WATCH_UPDATE ${item.key} "Dated too": due date cleared`].sort(),
            );
        });

        it('the assignee, whom it waits on, the cycle, the milestone, the parent and the project', async () => {
            const item = await watchedItem('Shaped');
            const parent = await newItem('Parent');
            const today = cycleToday();
            const cycle = await createCycle(owner(), { teamId, name: 'Sprint: one', startsOn: dayKey(today), endsOn: dayKey(addDays(today, 6)) });
            const milestone = await createMilestone(owner(), projectId, { name: 'Phase 1: launch' });
            const ana = as('ana');
            await assignWorkItem(ana, item.id, { assigneeId: users.viewer! });
            await setWorkItemWaitingOn(ana, item.id, { userId: users.viewer! });
            await setWorkItemWaitingOn(ana, item.id, { userId: null });
            await setWorkItemCycle(ana, item.id, { cycleId: cycle.id });
            await setWorkItemMilestone(ana, item.id, { milestoneId: milestone.id });
            await reparentWorkItem(ana, item.id, { parentId: parent.id });
            await reparentWorkItem(ana, item.id, { parentId: null });
            const { fromKey, toKey } = await moveWorkItemToProject(ana, item.id, { projectId: otherProjectId });
            const said = (key: string, what: string) => `boris: PM_WORK_ITEM_WATCH_UPDATE ${key} "Shaped": ${what}`;
            expect((await rung()).filter((r) => r.startsWith('boris'))).toEqual(
                [
                    ...['assignee changed', 'waiting on changed', 'waiting on cleared', 'cycle Sprint: one', 'milestone Phase 1: launch', 'moved under another work item', 'moved to the top level'].map((w) => said(fromKey, w)),
                    said(toKey, `moved from ${fromKey} to ${toKey}`),
                ].sort(),
            );
        });

        it("a new estimate in the team's unit and a cleared one; the same value again in none", async () => {
            await updateTeam(owner(), teamId, { estimateUnit: 'HOURS' });
            const item = await watchedItem('Sized');
            for (const value of [150, 150, null]) await setWorkItemEstimate(as('ana'), item.id, { value });
            await updateTeam(owner(), teamId, { estimateUnit: null });
            const said = (what: string) => `boris: PM_WORK_ITEM_WATCH_UPDATE ${item.key} "Sized": ${what}`;
            expect((await rung()).filter((r) => !r.startsWith('owner'))).toEqual([said('estimate 2h 30m'), said('estimate cleared')]);
        });

        it('a goal named and cleared (A16b); the same goal again in none', async () => {
            const goal = await createGoal(owner(), { title: 'Be: first' });
            const item = await watchedItem('Aimed');
            for (const goalId of [goal.id, goal.id, null]) await setWorkItemGoal(as('ana'), item.id, { goalId });
            const said = (what: string) => `boris: PM_WORK_ITEM_WATCH_UPDATE ${item.key} "Aimed": ${what}`;
            expect((await rung()).filter((r) => !r.startsWith('owner'))).toEqual([said('goal Be: first'), said('goal cleared')]);
        });

        it('a marked answer and its state, then the answer cleared', async () => {
            const item = await watchedItem('How?', { typeId: questionTypeId, dueDate: dayKey(addDays(cycleToday(), 5)), waitingOnUserId: users.ana });
            const comment = await addComment(as('boris'), item.id, { body: 'So.' });
            await clear();
            const marked = await markWorkItemAnswer(as('ana'), item.id, { commentId: comment.id });
            await clearWorkItemAnswer(as('ana'), item.id);
            const states = await listWorkflowStates(owner(), teamId);
            const done = states.find((s) => s.id === marked.stateId)!.name;
            // Its asker watches it from the start, so they hear the same three.
            expect((await rung()).filter((r) => r.startsWith('owner'))).toHaveLength(3);
            expect((await rung()).filter((r) => r.startsWith('boris')).map((r) => r.replace(/^boris: PM_WORK_ITEM_WATCH_UPDATE /, ''))).toEqual(
                [`${item.key} "How?": state ${todo.name} → ${done}`, `${item.key} "How?": answered`, `${item.key} "How?": answer cleared`].sort(),
            );
        });
    });

    describe('who is reached is decided when the bell is written', () => {
        it('not a deactivated member, nor one whose role sees no project; a viewer is', async () => {
            const item = await newItem('Followed');
            for (const who of ['paused', 'roleless', 'viewer']) await addWatcher(owner(), item.id, users[who]!);
            await prisma.tenantMembership.update({ where: { id: memberships.paused }, data: { status: 'DEACTIVATED' } });
            // An AI admin has no role in the module (decision 817).
            await prisma.tenantMembership.update({ where: { id: memberships.roleless }, data: { role: 'AI_ADMIN' } });
            await setWorkItemState(owner(), item.id, { stateId: doing.id });
            expect((await rung()).map((r) => r.split(':')[0])).toEqual(['viewer']);
        });

        it('nobody about an item of a project archived in the meantime, and nobody when the write is refused', async () => {
            const closed = (await createProject(owner(), { teamId, name: 'Closed', keyPrefix: 'BEC' })).id;
            const item = await newItem('Shut', { projectId: closed });
            await addWatcher(owner(), item.id, users.ana!);
            await setProjectArchived(owner(), closed, true);
            await expect(setWorkItemState(owner(), item.id, { stateId: doing.id })).rejects.toThrow(/archived/);
            const open = await watchedItem('Refused');
            await expect(setWorkItemState(owner(), open.id, { stateId: doing.id }, open.version + 7)).rejects.toThrow(/changed since/);
            await expect(assignWorkItem(owner(), open.id, { assigneeId: users.paused! })).rejects.toThrow();
            expect(await rung()).toEqual([]);
        });

        it('a type the workspace switched off writes no row; the others still ring', async () => {
            const item = await watchedItem('Quiet');
            await prisma.tenantNotificationSettings.create({ data: { tenantId: A, defaultFromEmail: 'bells@example.com', mutedInAppTypes: ['PM_WORK_ITEM_WATCH_UPDATE'] } });
            await assignWorkItem(owner(), item.id, { assigneeId: users.ana! });
            expect(await rung()).toEqual([`ana: PM_WORK_ITEM_ASSIGNED ${item.key} "Quiet" is now yours.`]);
        });
    });

    it('a transaction that rolls back rings nobody; a bell that fails undoes nothing', async () => {
        const item = await newItem('Kept');
        await expect(
            runInPmContext(owner(), async (db) => {
                ringAssigned(db, owner(), item.id, users.ana!);
                throw new Error('rolled back');
            }),
        ).rejects.toThrow('rolled back');
        const read = jest.spyOn(WorkItemRepository, 'listForFanOut').mockRejectedValueOnce(new Error('no bell today'));
        const assigned = await assignWorkItem(owner(), item.id, { assigneeId: users.ana! });
        expect(read).toHaveBeenCalledTimes(1);
        read.mockRestore();
        expect(assigned.assigneeId).toBe(users.ana);
        expect(await rung()).toEqual([]);
    });

    it('an open tab hears each row once it is committed, by its real id', async () => {
        const heard: Array<{ id: string; type: string; message: string }> = [];
        const stop = subscribeToNotifications({ tenantId: A, userId: users.ana!, send: (e) => void heard.push(e) });
        try {
            const item = await newItem('Live', { assigneeId: users.ana });
            const row = await prisma.notification.findFirst({ where: { tenantId: A, userId: users.ana } });
            expect(heard).toEqual([expect.objectContaining({ id: row!.id, type: 'PM_WORK_ITEM_ASSIGNED', message: `${item.key} "Live" is now yours.` })]);
        } finally {
            stop();
        }
    });

    it('an open Inbox hears that its person’s bells changed, and nothing about them (A28b)', async () => {
        mockPublish.mockClear();
        await newItem('Not in the notice', { assigneeId: users.ana });
        const bells = mockPublish.mock.calls.flatMap((call) => call[1] as Array<{ kind: string }>).filter((n) => n.kind === 'notification');
        expect(bells).toEqual([{ kind: 'notification', userId: users.ana }]);
    });

    it('intake: the notify list’s readers but the sender, then the wake’s snoozer', async () => {
        await setProjectIntake(owner(), projectId, { enabled: true, notifyUserIds: [users.owner!, users.ana!, users.boris!, users.viewer!] });
        const form = await createIntakeForm(owner(), { projectId, name: 'Help', definition: { fields: [] } });
        await clear();
        const sent = await sendIntakeRequest(as('ana'), form.id, { title: 'Printer jammed', body: SECRET, answers: {} });
        // A Viewer holds no intake key, and Ana sent it.
        expect(await rung()).toEqual(['boris: PM_INTAKE_REQUEST_RECEIVED BEL: "Printer jammed" arrived in intake.', 'owner: PM_INTAKE_REQUEST_RECEIVED BEL: "Printer jammed" arrived in intake.']);
        expect((await prisma.notification.findFirst({ where: { tenantId: A } }))!.linkUrl).toBe(`/t/${A}/pm/intake?request=${sent.id}`);

        await clear();
        const today = cycleToday();
        await snoozeIntakeRequest(as('boris'), sent.id, { until: dayKey(addDays(today, 2)) }, sent.version);
        const sys = await buildTenantSystemJobContext({ tenantId: A, job: 'pm-intake-snooze-wake' });
        expect(await wakeSnoozedRequests(sys, new Date(Date.now() + 3 * 86_400_000))).toEqual({ woken: 1 });
        expect(await rung()).toEqual(['boris: PM_INTAKE_REQUEST_WOKEN BEL: "Printer jammed" is back in intake.']);
    });
});
