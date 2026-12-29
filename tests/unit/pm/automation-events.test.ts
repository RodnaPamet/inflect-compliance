/**
 * The automation events' catalogue, field lists and recorder (Islestone
 * module A35a), without a database: every contract's fields are listed for
 * the trigger filter and nothing else is; the recorder stamps the workspace
 * and the actor, gathers one transaction's events into one write at its end,
 * and refuses a client no module transaction opened.
 *
 * Adapted from Islestone (`tests/unit/automation/automation-engine-parts.test.ts`),
 * same licensor.
 */
const mockInsert = jest.fn(async (..._args: unknown[]) => [] as string[]);
jest.mock('@/app-layer/repositories/pm/AutomationEventRepository', () => ({ AutomationEventRepository: { insertHeard: (...args: unknown[]) => mockInsert(...args) } }));
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: unknown, cb: (tx: unknown) => Promise<unknown>) => cb({ $queryRaw: jest.fn(async () => []) })),
    runInTenantReadContext: jest.fn(async (_ctx: unknown, cb: (tx: unknown) => Promise<unknown>) => cb({ $queryRaw: jest.fn(async () => []) })),
}));

import type { RequestContext } from '@/app-layer/types';
import { recordAutomationEvent, recordPageEvent, recordRuleEvent, recordWorkItemEvent } from '@/app-layer/usecases/pm/automation-events';
import type { AutomationEventDataMap } from '@/lib/pm/automation/event-contracts';
import { AUTOMATION_EVENT_FIELDS } from '@/lib/pm/automation/event-fields';
import { AUTOMATION_EVENT_NAMES, AUTOMATION_EVENTS, eventHasItem, isKnownAutomationEvent, isReservedAutomationEvent, isRuleScopedAutomationEvent } from '@/lib/pm/automation/events';
import { DATE_TRIGGERS, RECURRING_TRIGGER, scheduleKindFor } from '@/lib/pm/automation/schedule';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { isWebhookEvent } from '@/lib/pm/webhooks/events';

const item = { projectId: 'p', teamId: 't', version: 2 };
const review = { projectId: 'p', workItemId: 'w', roundNumber: 1 };
const intake = { projectId: 'p', channel: 'EMAIL', status: 'PENDING', formId: null, workItemId: null, declineReason: null } as const;
const checklist = { projectId: 'p', checklistId: 'cl', workItemId: null };
const page = { projectId: null, kind: 'TEXT' } as const;
const onDate = { date: '2027-02-01', offsetDays: -1, fireDay: '2027-01-31' };
/** One payload of every contract; a field missing or extra here is a type error. */
const EXAMPLES: AutomationEventDataMap = {
    WORK_ITEM_CREATED: { ...item, typeId: 'ty', stateId: 's', stateCategory: 'BACKLOG', priority: 'NONE', assigneeId: null, parentId: null },
    WORK_ITEM_UPDATED: { ...item, changed: ['title'] },
    WORK_ITEM_STATE_CHANGED: { ...item, fromStateId: 'a', toStateId: 'b', fromCategory: 'BACKLOG', toCategory: 'DONE' },
    WORK_ITEM_ASSIGNED: { ...item, fromAssigneeId: null, toAssigneeId: 'u' },
    WORK_ITEM_WAITING_ON_CHANGED: { ...item, fromUserId: null, toUserId: null, fromFirmId: null, toFirmId: 'f' },
    WORK_ITEM_LABELS_CHANGED: { ...item, added: [], removed: [] },
    WORK_ITEM_FIELD_CHANGED: { ...item, fieldId: 'f' },
    WORK_ITEM_CYCLE_CHANGED: { ...item, fromCycleId: null, toCycleId: 'c' },
    WORK_ITEM_MILESTONE_CHANGED: { ...item, fromMilestoneId: null, toMilestoneId: 'm' },
    WORK_ITEM_GOAL_CHANGED: { ...item, fromGoalId: null, toGoalId: 'g' },
    WORK_ITEM_ESTIMATE_CHANGED: { ...item, unit: 'POINTS' },
    WORK_ITEM_RELATION_ADDED: { ...item, relationType: 'BLOCKS', otherItemId: 'o' },
    WORK_ITEM_RELATION_REMOVED: { ...item, relationType: 'BLOCKS', otherItemId: 'o' },
    WORK_ITEM_MOVED: { ...item, fromProjectId: 'p', toProjectId: 'q' },
    WORK_ITEM_DELETED: { ...item, deletionId: 'd' },
    WORK_ITEM_RESTORED: { ...item, deletionId: 'd' },
    COMMENT_ADDED: { projectId: 'p', workItemId: 'w', authorUserId: 'u' },
    REVIEW_ROUND_SENT: review,
    REVIEW_ROUND_COMPLETED: review,
    REVIEW_ROUND_RETURNED: review,
    CYCLE_COMPLETED: { projectId: null, teamId: 't' },
    INTAKE_REQUEST_RECEIVED: intake,
    INTAKE_REQUEST_DECIDED: intake,
    CHECKLIST_RECORD_STARTED: { ...checklist, versionNumber: 1 },
    CHECK_RESULT_RECORDED: { ...checklist, checkKey: 'k', result: 'PASSED' },
    CHECKLIST_SECTION_SIGNED: { ...checklist, sectionKey: 'k', signerUserId: 'u' },
    CHECKLIST_RECORD_MOVED: { ...checklist, fromVersionNumber: 1, toVersionNumber: 2 },
    CHECKLIST_RECORD_COMPLETED: checklist,
    CHECKLIST_RECORD_CANCELLED: checklist,
    PAGE_CREATED: { ...page, parentId: null },
    PAGE_RENAMED: page,
    PAGE_MOVED: { ...page, parentId: null, fromProjectId: 'p' },
    PAGE_DELETED: page,
    PAGE_RESTORED: page,
    PAGE_EDITED: { ...page, editorUserId: 'u' },
    PAGE_COMMENT_ADDED: { ...page, commentId: 'c', authorUserId: 'u' },
    WORK_ITEM_DUE: { ...item, ...onDate },
    CYCLE_STARTED: { projectId: null, teamId: 't', ...onDate },
    MILESTONE_DUE: { projectId: 'p', ...onDate },
    RULE_SCHEDULE_FIRED: { projectId: null, scheduledFor: '2027-02-01T07:00:00.000Z' },
};

const ctx = { tenantId: 't1', userId: 'u1', requestId: 'r1' } as unknown as RequestContext;
const job = { ...ctx, userId: 'sys_t1', actorType: 'JOB' } as RequestContext;
const ref = { id: 'w1', projectId: 'p1', teamId: 'team1' };
const written = () => mockInsert.mock.calls.map((c) => c[2] as Array<Record<string, unknown>>);

beforeEach(() => mockInsert.mockClear());

describe('the catalogue', () => {
    it("lists exactly each payload's fields for the trigger filter", () => {
        const listed = Object.fromEntries(AUTOMATION_EVENT_NAMES.map((n) => [n, [...AUTOMATION_EVENT_FIELDS[n]].sort()]));
        const held = Object.fromEntries(AUTOMATION_EVENT_NAMES.map((n) => [n, Object.keys(EXAMPLES[n]).sort()]));
        expect(listed).toEqual(held);
    });

    it('knows its names and nothing else, not even an inherited one', () => {
        expect(['WORK_ITEM_CREATED', 'WORK_ITEM_DUE', 'PULL_REQUEST_MERGED', 'constructor', 'toString', ''].map(isKnownAutomationEvent)).toEqual([true, true, false, false, false, false]);
        expect(['WORK_ITEM_CREATED', 'WORK_ITEM_DUE', 'PULL_REQUEST_MERGED', 'constructor'].map(isReservedAutomationEvent)).toEqual([false, false, true, false]);
    });

    it('says which events have a work item to act on', () => {
        expect(AUTOMATION_EVENT_NAMES.filter((n) => !eventHasItem(n)).map((n) => AUTOMATION_EVENTS[n].entityType)).toEqual([
            'Cycle',
            'IntakeRequest',
            'IntakeRequest',
            ...Array<string>(7).fill('Page'),
            'Cycle',
            'Milestone',
            'PmAutomationRule',
        ]);
    });

    it("knows a rule's own events, the ones a schedule drives, and offers no webhook them", () => {
        expect(AUTOMATION_EVENT_NAMES.filter(isRuleScopedAutomationEvent)).toEqual([...DATE_TRIGGERS, RECURRING_TRIGGER]);
        expect(AUTOMATION_EVENT_NAMES.filter((n) => scheduleKindFor(n) !== null)).toEqual(AUTOMATION_EVENT_NAMES.filter(isRuleScopedAutomationEvent));
        expect(AUTOMATION_EVENT_NAMES.filter((n) => !isWebhookEvent(n))).toEqual(AUTOMATION_EVENT_NAMES.filter(isRuleScopedAutomationEvent));
    });
});

describe('the recorder', () => {
    it("writes one transaction's events once, at its end, stamped with the workspace and the actor", async () => {
        const order: string[] = [];
        mockInsert.mockImplementationOnce(async () => {
            order.push('written');
            return [];
        });
        await runInPmContext(ctx, async (db) => {
            recordWorkItemEvent(db, ctx, 'WORK_ITEM_ASSIGNED', ref, { fromAssigneeId: null, toAssigneeId: 'u2' });
            recordWorkItemEvent(db, job, 'WORK_ITEM_DELETED', ref, { deletionId: 'd1' }, 'w1:deleted:d1');
            recordPageEvent(db, ctx, 'PAGE_RENAMED', { id: 'pg', projectId: null, kind: 'CANVAS' }, 'pg:v2', {});
            order.push('changed');
        });
        expect(order).toEqual(['changed', 'written']);
        expect(mockInsert).toHaveBeenCalledTimes(1);
        const none = { rootExecutionId: null, sourceExecutionId: null, depth: 0 };
        expect(written()[0]).toEqual([
            { event: 'WORK_ITEM_ASSIGNED', entityType: 'WorkItem', entityId: 'w1', projectId: 'p1', stableKey: null, actorUserId: 'u1', actorType: 'USER', data: { projectId: 'p1', teamId: 'team1', fromAssigneeId: null, toAssigneeId: 'u2' }, ...none },
            { event: 'WORK_ITEM_DELETED', entityType: 'WorkItem', entityId: 'w1', projectId: 'p1', stableKey: 'w1:deleted:d1', actorUserId: 'sys_t1', actorType: 'JOB', data: { projectId: 'p1', teamId: 'team1', deletionId: 'd1' }, ...none },
            { event: 'PAGE_RENAMED', entityType: 'Page', entityId: 'pg', projectId: null, stableKey: 'pg:v2', actorUserId: 'u1', actorType: 'USER', data: { projectId: null, kind: 'CANVAS' }, ...none },
        ]);
    });

    it("names the rule a date or a schedule fires for, and the time it waits for", async () => {
        const at = new Date('2027-02-01T09:00:00Z');
        await runInPmContext(job, async (db) => {
            recordRuleEvent(db, job, 'r1', { event: 'RULE_SCHEDULE_FIRED', entityId: 'r1', stableKey: 's', data: { projectId: null, scheduledFor: 's' } }, at);
        });
        expect(written()[0]).toMatchObject([{ event: 'RULE_SCHEDULE_FIRED', entityType: 'PmAutomationRule', targetRuleId: 'r1', dueAt: at, actorType: 'JOB', depth: 0 }]);
    });

    it('a change that fails records nothing, and an outbox that fails fails the change', async () => {
        const event = { event: 'CYCLE_COMPLETED', entityId: 'c1', stableKey: 'c1:completed', data: { projectId: null, teamId: 'team1' } } as const;
        await expect(
            runInPmContext(ctx, async (db) => {
                recordAutomationEvent(db, ctx, event);
                throw new Error('rolled back');
            }),
        ).rejects.toThrow('rolled back');
        expect(mockInsert).not.toHaveBeenCalled();
        mockInsert.mockRejectedValueOnce(new Error('no outbox'));
        await expect(runInPmContext(ctx, async (db) => recordAutomationEvent(db, ctx, event))).rejects.toThrow('no outbox');
    });

    it('refuses a read, a client no module transaction opened, and another workspace', async () => {
        const record = (db: unknown, c: RequestContext = ctx) => recordWorkItemEvent(db as never, c, 'WORK_ITEM_UPDATED', ref, { changed: ['title'] });
        await expect(runInPmReadContext(ctx, async (db) => record(db))).rejects.toThrow('a read context writes nothing');
        expect(() => record({})).toThrow('not opened by runInPmContext');
        await expect(runInPmContext(ctx, async (db) => record(db, { ...ctx, tenantId: 't2' }))).rejects.toThrow('another workspace');
        expect(mockInsert).not.toHaveBeenCalled();
    });
});
