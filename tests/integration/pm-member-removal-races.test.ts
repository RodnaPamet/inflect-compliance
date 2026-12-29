/**
 * A member's removal while others write what names the person (issue #6908), against a
 * real database.
 *
 * The removal and the writers keep one lock order: the rows, then the person's
 * membership. Each case stops a writer inside its transaction, at the place it names,
 * lets the removal run until it waits, and lets both go on; PostgreSQL says who waits.
 * Whatever the moment, nobody is refused with a deadlock, the person is gone, and
 * nothing names them.
 *
 * The other half: a create that leaves out whoever a template or a repeat names and who
 * is no member any more does so too when they leave while it runs.
 */
jest.mock('@/app-layer/jobs/queue', () => ({ ...jest.requireActual('@/app-layer/jobs/queue'), enqueue: async () => ({ id: 'job' }) }));

import type { PrismaClient } from '@prisma/client';

import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { addDays, dayKey } from '@/app-layer/domain/pm/cycle';
import { ChecklistRecordRepository } from '@/app-layer/repositories/pm/ChecklistRecordRepository';
import { GoalRepository } from '@/app-layer/repositories/pm/GoalRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { TimeEntryRepository } from '@/app-layer/repositories/pm/TimeEntryRepository';
import { AddCommentSchema } from '@/app-layer/schemas/pm/work-item.schemas';
import type { RequestContext } from '@/app-layer/types';
import { createApiKey } from '@/app-layer/usecases/api-keys';
import { createCustomField } from '@/app-layer/usecases/pm/custom-field';
import { cycleToday } from '@/app-layer/usecases/pm/cycle';
import { delegateWorkItem } from '@/app-layer/usecases/pm/delegate';
import { createGoal } from '@/app-layer/usecases/pm/goal';
import { createInitiative } from '@/app-layer/usecases/pm/initiative';
import { createProject } from '@/app-layer/usecases/pm/project';
import { takeOutOfProject } from '@/app-layer/usecases/pm/project-access';
import { cleanUpAfterLostSight } from '@/app-layer/usecases/pm/project-outsiders';
import { setWorkItemRecurrence } from '@/app-layer/usecases/pm/recurrence';
import { runWorkspaceRecurrences } from '@/app-layer/usecases/pm/recurrence-run';
import { createStatusReportDefinition } from '@/app-layer/usecases/pm/status-report-definition';
import { startDueStatusReportDrafts } from '@/app-layer/usecases/pm/status-report-schedule';
import { startTimer } from '@/app-layer/usecases/pm/time-entry';
import { assignWorkItem, createWorkItem, setWorkItemWaitingOn } from '@/app-layer/usecases/pm/work-item';
import { bulkAssignWorkItems } from '@/app-layer/usecases/pm/work-item-bulk';
import { addComment } from '@/app-layer/usecases/pm/work-item-collab';
import { createWorkItemTemplate, updateWorkItemTemplate } from '@/app-layer/usecases/pm/work-item-template';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { DELEGATE_TOOL_NAMES } from '@/lib/pm/delegate/types';

import { prismaTestClient } from '../helpers/db';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { clearProjects, holdEverything, stillNamed } from '../helpers/pm-holdings';
import { outcomeOf, reaches, stopAt, untilWaiting } from '../helpers/two-at-once';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(240_000);

describeFn("a member's removal beside whoever writes what names them", () => {
    const prisma: PrismaClient = prismaTestClient();
    const w = new PmAnalyticsWorld(prisma, 'pm-leave');
    const savedSending = process.env.PM_STATUS_REPORT_SENDING;
    let owner: RequestContext;
    let n = 0;

    /** Somebody new, who will leave: the key they are known by, their id, and their removal. */
    async function somebody() {
        const key = `leaver${(n += 1)}`;
        const userId = await w.addMember(key, 'EDITOR');
        const membership = () => prisma.tenantMembership.findFirst({ where: { tenantId: w.tenantId, userId } });
        const { id: membershipId } = (await membership())!;
        return { key, userId, leaves: () => outcomeOf(removeTenantMember(owner, { membershipId })), isGone: async () => (await membership()) === null };
    }
    const item = async (assigneeId: string | null = null, by = owner) => (await createWorkItem(by, { projectId: w.projectId, typeId: w.typeId, title: 'Beam', assigneeId })).id;
    const named = async (id: string) => {
        const { assigneeId, waitingOnUserId } = await prisma.workItem.findUniqueOrThrow({ where: { id } });
        return [assigneeId, waitingOnUserId];
    };

    /** An agent that works from elsewhere, to whom items can be handed. */
    async function helper(): Promise<string> {
        const mine = { tenantId: w.tenantId, ownerUserId: owner.userId };
        const system = await prisma.aiSystem.create({ data: { ...mine, name: 'Host' } });
        const agent = await prisma.registeredAgent.create({
            data: { ...mine, aiSystemId: system.id, name: 'Helper', autonomyLevel: 2, dataAccessScope: 'READ_TENANT_DATA', reversibility: 'REVERSIBLE', provenance: 'FIRST_PARTY', status: 'ACTIVE', riskTier: 'LOW', riskTierScoredAt: new Date() },
        });
        await prisma.registeredAgentTool.createMany({ data: DELEGATE_TOOL_NAMES.map((toolName) => ({ tenantId: w.tenantId, agentId: agent.id, toolName, grantedByUserId: owner.userId })) });
        await createApiKey(owner, { name: 'Helper', scopes: ['mcp:read', 'pm:read', 'pm_work_items:read'], agentId: agent.id } as never);
        return agent.id;
    }

    const waiting = (count: number, orOver?: Promise<string>) => untilWaiting(prisma, count, orOver);

    beforeAll(async () => {
        await w.open();
        owner = w.as('owner');
        process.env.PM_STATUS_REPORT_SENDING = '1';
    });
    afterAll(async () => {
        if (savedSending === undefined) delete process.env.PM_STATUS_REPORT_SENDING;
        else process.env.PM_STATUS_REPORT_SENDING = savedSending;
        await clearProjects(w);
        await w.close();
    });
    afterEach(() => jest.restoreAllMocks());

    /**
     * Three at once on one row: the first has named the person there and not committed; the
     * removal finds nothing yet and waits for the first at the membership; the second waits
     * for the first at the row, gets it, and asks for the membership in its turn.
     */
    async function threeAtOnce(of: { leaves(): Promise<string> }, first: () => Promise<unknown>, second: () => Promise<unknown>): Promise<string[]> {
        const [holds, asks] = stopAt(PmMemberRepository, 'lockActiveUserIds', ['after', 'before']);
        const one = outcomeOf(first());
        await reaches(holds!, one);
        const removal = of.leaves();
        await waiting(1);
        const two = outcomeOf(second());
        await waiting(2);
        holds!.goOn();
        const answered = await one;
        await reaches(asks!, two);
        // The removal has seen the row by now, and waits for whoever holds it.
        await waiting(1);
        asks!.goOn();
        return [answered, await two, await removal];
    }

    describe('the rows, then the membership', () => {
        it('an item that one gives to them while another says it waits on them', async () => {
            const p = await somebody();
            const id = await item();
            expect(await threeAtOnce(p, () => assignWorkItem(owner, id, { assigneeId: p.userId }), () => setWorkItemWaitingOn(owner, id, { userId: p.userId }))).toEqual(['done', 'done', 'done']);
            expect([await p.isGone(), await named(id)]).toEqual([true, [null, null]]);
        });

        it('an item template that two people make theirs', async () => {
            const p = await somebody();
            const { id } = await createWorkItemTemplate(owner, w.projectId, { name: 'Weekly', title: 'Weekly' });
            const name = () => updateWorkItemTemplate(owner, w.projectId, id, { assigneeId: p.userId });
            expect(await threeAtOnce(p, name, name)).toEqual(['done', 'done', 'done']);
            expect([await p.isGone(), (await prisma.workItemTemplate.findUniqueOrThrow({ where: { id } })).assigneeId]).toEqual([true, null]);
        });

        it('an item given to them that comes before one they had already, while somebody changes both', async () => {
            const p = await somebody();
            const other = await w.addMember(`other${n}`, 'EDITOR');
            const [before, after] = [await item(), await item()].sort();
            await assignWorkItem(owner, after!, { assigneeId: p.userId });
            const [holds] = stopAt(PmMemberRepository, 'lockActiveUserIds', ['after']);
            const one = outcomeOf(assignWorkItem(owner, before!, { assigneeId: p.userId }));
            await reaches(holds!, one);
            const removal = p.leaves();
            await waiting(1);
            const both = outcomeOf(bulkAssignWorkItems(owner, { workItemIds: [before!, after!], assigneeId: other }));
            await waiting(2);
            holds!.goOn();
            expect([await one, await both, await removal]).toEqual(['done', 'done', 'done']);
            expect([await p.isGone(), await named(before!), await named(after!)]).toEqual([true, [other, null], [other, null]]);
        });

        it('a status report the schedule starts for them', async () => {
            const p = await somebody();
            const { id } = await createStatusReportDefinition(owner, w.projectId, { name: 'Weekly', frequency: 'WEEKLY', sections: ['SUMMARY'], ownerUserId: p.userId, autoDraft: true });
            const system = await buildTenantSystemJobContext({ tenantId: w.tenantId, job: 'pm-status-report-draft' });
            // The definition's row is held, and its writer is asked for next.
            const [asks] = stopAt(PmMemberRepository, 'statusReportWritersAmong', ['before']);
            const run = startDueStatusReportDrafts(system);
            const ran = run.then(({ started, failed }) => `${started} started, ${failed} failed`);
            await reaches(asks!, ran);
            const removal = p.leaves();
            await waiting(1);
            asks!.goOn();
            expect([await ran, await removal]).toEqual(['1 started, 0 failed', 'done']);
            expect([await p.isGone(), (await prisma.statusReportDefinition.findUniqueOrThrow({ where: { id } })).ownerUserId]).toEqual([true, null]);
        });

        it('a timer they start on an item of theirs', async () => {
            const p = await somebody();
            const id = await item(p.userId);
            const [starts] = stopAt(TimeEntryRepository, 'create', ['before']);
            const timer = outcomeOf(startTimer(w.as(p.key, 'MEMBER'), { workItemId: id, timeZone: 'UTC' }));
            await reaches(starts!, timer);
            const removal = p.leaves();
            await waiting(1);
            starts!.goOn();
            expect([await timer, await removal]).toEqual(['done', 'done']);
            expect([await p.isGone(), await prisma.timeEntry.count({ where: { tenantId: w.tenantId, userId: p.userId, minutes: null } })]).toEqual([true, 0]);
        });

        it('an agent they handed an item to, asked again by a comment that mentions them', async () => {
            const p = await somebody();
            const id = await item(owner.userId);
            const agentId = await helper();
            await delegateWorkItem(w.as(p.key, 'MEMBER'), id, { agentId });
            const [asks] = stopAt(PmMemberRepository, 'lockActiveUserIds', ['before']);
            const content = [{ type: 'agentMention', attrs: { id: agentId } }, { type: 'text', text: ' ask ' }, { type: 'personMention', attrs: { id: p.userId } }];
            const comment = outcomeOf(addComment(owner, id, AddCommentSchema.parse({ body: { type: 'doc', content: [{ type: 'paragraph', content }] } })));
            await reaches(asks!, comment);
            const removal = p.leaves();
            await waiting(1);
            asks!.goOn();
            expect([await comment, await removal]).toEqual(['done', 'done']);
            expect([await p.isGone(), await prisma.delegateSession.count({ where: { tenantId: w.tenantId, startedByUserId: p.userId, endedAt: null } })]).toEqual([true, 0]);
        });

        // Whoever links something to a goal reads it, and changes nothing of it: they may hold the membership already.
        it.each([
            ['an initiative', (goalId: string, leadUserId: string) => createInitiative(owner, { name: 'Works', goalId, leadUserId })],
            ['a goal', (parentId: string, leadUserId: string) => createGoal(owner, { title: 'Below', parentId, leadUserId })],
        ])('%s that they are to lead, under a goal of theirs', async (_what, make) => {
            const p = await somebody();
            const goal = await createGoal(owner, { title: 'Above', leadUserId: p.userId });
            const [holds] = stopAt(PmMemberRepository, 'lockActiveUserIds', ['after']);
            const made = outcomeOf(make(goal.id, p.userId));
            await reaches(holds!, made);
            const removal = p.leaves();
            await waiting(1);
            holds!.goOn();
            expect([await made, await removal]).toEqual(['done', 'done']);
            const leads = await Promise.all([prisma.goal.count({ where: { leadUserId: p.userId } }), prisma.initiative.count({ where: { leadUserId: p.userId } })]);
            expect([await p.isGone(), leads]).toEqual([true, [0, 0]]);
        });

        it('an item for a goal of theirs, under an item of theirs', async () => {
            const p = await somebody();
            const [goal, parentId] = [await createGoal(owner, { title: 'Above', leadUserId: p.userId }), await item(p.userId)];
            const [reads] = stopAt(GoalRepository, 'lockForKeyShare', ['after']);
            const made = outcomeOf(createWorkItem(owner, { projectId: w.projectId, typeId: w.typeId, title: 'Below', parentId, goalId: goal.id }));
            await reaches(reads!, made);
            // Whether it waits for the goal or passes it.
            const removal = p.leaves();
            await waiting(1, removal);
            reads!.goOn();
            expect([await made, await removal]).toEqual(['done', 'done']);
            expect([await p.isGone(), await named(parentId)]).toEqual([true, [null, null]]);
        });

        it('a private project they were taken out of, whose clean-up takes their name off everything beside its items', async () => {
            const p = await somebody();
            const { id: projectId } = await createProject(owner, { teamId: w.teamId, name: 'Closed', keyPrefix: 'CLS', isPrivate: true, userIds: [p.userId] });
            const held = await holdEverything(w, projectId, p.key);
            await takeOutOfProject(owner, projectId, p.userId);
            const [clears] = stopAt(ChecklistRecordRepository, 'clearSignerOf', ['after']);
            const system = await buildTenantSystemJobContext({ tenantId: w.tenantId, job: 'pm-access-cleanup' });
            const cleanUp = outcomeOf(cleanUpAfterLostSight(system, { projectId }));
            await reaches(clears!, cleanUp);
            const removal = p.leaves();
            await waiting(1);
            clears!.goOn();
            expect([await cleanUp, await removal]).toEqual(['done', 'done']);
            // The repeat they own goes on hold when it runs next.
            expect([await p.isGone(), await stillNamed(w, held, p.key)]).toEqual([true, ['REPEAT']]);
        });
    });

    describe('whoever a template or a repeat names, gone while the item is made', () => {
        /** Make items, the first time stopped once the people they name were found to be members, and have `p` leave there. */
        async function whileTheyLeave<T>(p: { leaves(): Promise<string> }, make: () => Promise<T>): Promise<T> {
            const [read] = stopAt(PmMemberRepository, 'activeUserIds', ['after']);
            const made = make();
            await reaches(read!, made.then((x) => JSON.stringify(x), String));
            expect(await p.leaves()).toBe('done');
            read!.goOn();
            return made;
        }
        const field = async (name: string) => (await createCustomField(owner, w.projectId, { name: `${name} ${n}`, type: 'PERSON' })).id;

        it.each([
            ['its assignee and the person in one of its fields', true],
            // Refused once the item's row is written, not before.
            ['the person in one of its fields', false],
        ])("a template: %s, left out as anybody who had left before", async (_whom, alsoAssignee) => {
            const p = await somebody();
            const [checker, other] = [await field('Checker'), await field('Other')];
            const title = `Visit ${n}`;
            const { id: templateId } = await createWorkItemTemplate(owner, w.projectId, { name: title, title, assigneeId: alsoAssignee ? p.userId : null, customFields: { [checker]: p.userId, [other]: owner.userId } });
            const made = await whileTheyLeave(p, () => createWorkItem(owner, { projectId: w.projectId, typeId: w.typeId, templateId }));
            // The removal took them off the template; the value of its field stays there, and is named.
            expect(made).toMatchObject({ title, assigneeId: null, templateSkipped: [`field:${checker}`], customFields: { [other]: owner.userId } });
            const entries = await prisma.auditLog.findMany({ where: { tenantId: w.tenantId, action: 'WORK_ITEM_CREATED', entityId: made.id } });
            expect(entries.map((e) => (e.metadataJson as { templateSkipped?: string[] }).templateSkipped)).toEqual([made.templateSkipped]);
            expect(await prisma.workItem.count({ where: { tenantId: w.tenantId, title } })).toBe(1);
        });

        it('somebody whom the request itself names is refused, template or not', async () => {
            const p = await somebody();
            const { id: templateId } = await createWorkItemTemplate(owner, w.projectId, { name: `Plain ${n}`, title: 'Plain', assigneeId: owner.userId });
            const made = whileTheyLeave(p, () => createWorkItem(owner, { projectId: w.projectId, typeId: w.typeId, templateId, assigneeId: p.userId }));
            await expect(made).rejects.toMatchObject({ status: 400, details: { reason: 'NOT_A_MEMBER' } });
            expect(await prisma.workItem.count({ where: { tenantId: w.tenantId, title: 'Plain' } })).toBe(0);
        });

        it('a repeat makes its copy without them the same night', async () => {
            const p = await somebody();
            const today = cycleToday();
            const source = await createWorkItem(owner, { projectId: w.projectId, typeId: w.typeId, title: 'Rounds', assigneeId: p.userId, waitingOnUserId: p.userId, dueDate: dayKey(today) });
            const rule = await setWorkItemRecurrence(owner, source.id, { frequency: 'DAILY', interval: 1, weekdays: [], leadDays: 0 });
            const system = await buildTenantSystemJobContext({ tenantId: w.tenantId, job: 'pm-work-item-recurrence' });
            expect(await whileTheyLeave(p, () => runWorkspaceRecurrences(system, addDays(today, 1)))).toMatchObject({ rules: 1, created: 1, held: 0, failed: 0 });
            const copies = await prisma.workItem.findMany({ where: { tenantId: w.tenantId, recurrenceId: rule.id }, select: { title: true, assigneeId: true, waitingOnUserId: true } });
            expect(copies).toEqual([{ title: 'Rounds', assigneeId: null, waitingOnUserId: null }]);
        });
    });
});
