/**
 * The automation engine's parts that need no database (Islestone module A35b):
 * the trigger filter, the actions' configurations, the keys a rule holds, its
 * conditions as the list's query, a rule's text, how a refusal is recorded, the
 * execution's permissions, the audit stamp and what is queued.
 *
 * Adapted from Islestone (`tests/unit/automation/automation-engine-parts.test.ts`),
 * same licensor.
 */
const mockEnqueue = jest.fn(async (..._args: unknown[]) => ({ id: 'j' }));
jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: (...a: unknown[]) => mockEnqueue(...a) }));

import { withAutomationStamp } from '@/app-layer/events/audit';
import { dayAfterEvent, needsItem, noticeAbout, refusalCode, refused, renderPlaceholders } from '@/app-layer/usecases/pm/automation-actions';
import { conditionsOf, conditionsToListQuery } from '@/app-layer/usecases/pm/automation-conditions';
import { permissionsHolding } from '@/app-layer/usecases/pm/automation-context';
import { enqueueAutomationEvents, enqueueChainedRule } from '@/app-layer/usecases/pm/automation-enqueue';
import { ConflictError, forbidden, NotFoundError, ValidationError } from '@/lib/errors/types';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { AGENT_TEXT_MAX, parseActionConfig } from '@/lib/pm/automation/action-config';
import { actionKeysFor, AUTOMATION_READ_KEYS, conditionKeysFor, saveKeysFor } from '@/lib/pm/automation/action-keys';
import { fieldsOfFilter, matchesFilter, type FilterGroup } from '@/lib/pm/automation/filters';
import { DELEGATE_LIMITS } from '@/lib/pm/delegate/types';

import { makeRequestContext } from '../../helpers/make-context';

const all = (...conditions: FilterGroup['conditions']): FilterGroup => ({ logic: 'AND', conditions });
const any = (...conditions: FilterGroup['conditions']): FilterGroup => ({ logic: 'OR', conditions });

describe('the trigger filter', () => {
    const data = { priority: 'HIGH', version: 5, internal: false, assigneeId: null, added: ['a', 'b'] };
    const cases: Array<[string, boolean, unknown]> = [
        ['no filter', true, null],
        ['an empty group', true, all()],
        ['something that is no group', false, { field: 'priority' }],
        ['equal', true, all({ field: 'priority', operator: 'eq', value: 'HIGH' })],
        ['a number as text', true, all({ field: 'version', operator: 'eq', value: '5' })],
        ['a boolean as text', true, all({ field: 'internal', operator: 'eq', value: 'false' })],
        ['not equal to what is not set', true, all({ field: 'assigneeId', operator: 'neq', value: 'u' })],
        ['a field the event lacks, even negated', false, all({ field: 'title', operator: 'neq', value: 'x' })],
        ['a field of every object', false, all({ field: 'constructor', operator: 'neq', value: 'x' })],
        ['one of', true, all({ field: 'priority', operator: 'in', value: ['LOW', 'HIGH'] })],
        ['one of nothing', false, all({ field: 'priority', operator: 'in', value: [] })],
        ['none of', true, all({ field: 'priority', operator: 'not_in', value: ['LOW'] })],
        ['none of nothing', false, all({ field: 'priority', operator: 'not_in', value: [] })],
        ['more than', true, all({ field: 'version', operator: 'gt', value: 4 })],
        ['less than itself', false, all({ field: 'version', operator: 'lt', value: 5 })],
        ['more than, on a word', false, all({ field: 'priority', operator: 'gt', value: 1 })],
        ['a list that holds it', true, all({ field: 'added', operator: 'contains', value: 'b' })],
        ['a list that does not', false, all({ field: 'added', operator: 'contains', value: 'c' })],
        ['every one of two', false, all({ field: 'version', operator: 'gt', value: 4 }, { field: 'priority', operator: 'eq', value: 'LOW' })],
        ['a group in a group', true, all({ field: 'version', operator: 'gt', value: 4 }, any({ field: 'priority', operator: 'eq', value: 'LOW' }, { field: 'priority', operator: 'eq', value: 'HIGH' }))],
        ['an operator nobody knows', false, all({ field: 'priority', operator: 'like' as never, value: 'HIGH' })],
    ];
    it('answers each of these', () => {
        expect(cases.filter(([, expected, filter]) => matchesFilter(data, filter) !== expected).map(([name]) => name)).toEqual([]);
        expect(fieldsOfFilter(all({ field: 'a', operator: 'eq', value: 1 }, any({ field: 'b', operator: 'eq', value: 1 })))).toEqual(['a', 'b']);
    });
});

describe("the actions' configurations", () => {
    const parses: Array<[string, unknown]> = [
        ['SET_FIELD', { field: 'priority', priority: 'LOW' }],
        ['SET_FIELD', { field: 'dueDate', value: { offsetDays: -1 } }],
        ['SET_FIELD', { field: 'dueDate', value: { date: null } }],
        ['SET_FIELD', { field: 'customField', fieldId: 'f', value: ['x'] }],
        ['ASSIGN', { assignee: { kind: 'nobody' } }],
        ['ADD_COMMENT', { body: 'Hello {key}' }],
        ['CREATE_WORK_ITEM', { projectId: 'p', templateId: 't' }],
        ['CREATE_WORK_ITEM', { projectId: 'p', typeId: 't', title: 'x' }],
        ['NOTIFY', { words: '{key} is ready', roles: ['WATCHERS'] }],
        ['NOTIFY', { words: 'x', userIds: ['u'], recipientListIds: ['l'] }],
        ['NOTIFY', { words: 'x', chatChannelIds: ['c1', 'c2', 'c3', 'c4', 'c5'] }],
        ['HAND_TO_AGENT', { agentId: 'a', text: 'x'.repeat(AGENT_TEXT_MAX) }],
    ];
    const refuses: Array<[string, unknown]> = [
        // A person's judgement and a person's act are no rule's to set.
        ['SET_FIELD', { field: 'estimate', value: 3 }],
        ['SET_FIELD', { field: 'answer', value: 'yes' }],
        ['SET_FIELD', { field: 'dueDate', value: { date: '2027-01-01', offsetDays: 1 } }],
        ['SET_FIELD', { field: 'dueDate', value: {} }],
        ['SET_FIELD', { field: 'priority', priority: 'LOW', stateId: 's' }],
        ['ASSIGN', { assignee: { kind: 'member' } }],
        ['ADD_COMMENT', { body: '  ' }],
        ['CREATE_WORK_ITEM', { projectId: 'p', title: 'x' }],
        ['NOTIFY', { words: 'x' }],
        ['NOTIFY', { words: 'x'.repeat(281), userIds: ['u'] }],
        ['NOTIFY', { words: 'x', roles: ['REPORTER'] }],
        ['NOTIFY', { words: 'x', userIds: ['u'], chatChannelIds: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'] }],
        ['NOTIFY', { words: 'x', chatChannelIds: ['c', 'c'] }],
        ['CREATE_TASK', { title: 'x' }],
        ['HAND_TO_AGENT', { agentId: 'a', text: '  ' }],
        ['HAND_TO_AGENT', { agentId: '', text: 'x' }],
        ['HAND_TO_AGENT', { agentId: 'a', text: 'x'.repeat(AGENT_TEXT_MAX + 1) }],
        // Whose rights the agent has is never the rule's setting: it is whoever saved it.
        ['HAND_TO_AGENT', { agentId: 'a', text: 'x', asUserId: 'u' }],
    ];
    it('take what they say and refuse the rest', () => {
        expect(parses.filter(([type, raw]) => parseActionConfig(type, raw)?.actionType !== type)).toEqual([]);
        expect(refuses.filter(([type, raw]) => parseActionConfig(type, raw) !== null)).toEqual([]);
        expect(parses.filter(([type, raw]) => !needsItem(parseActionConfig(type, raw)!)).map(([type]) => type)).toEqual(['CREATE_WORK_ITEM', 'CREATE_WORK_ITEM', 'NOTIFY', 'NOTIFY', 'NOTIFY']);
    });

    it('ask an agent for no more than one run of it takes', () => {
        expect(AGENT_TEXT_MAX).toBeLessThanOrEqual(DELEGATE_LIMITS.runPrompt);
    });
});

describe('the keys a rule holds', () => {
    const keys = (type: string, raw: unknown) => actionKeysFor(parseActionConfig(type, raw)!).map((k) => k.join('.'));
    it("are its action's and its conditions', and a goal's when one is named", () => {
        expect(keys('SET_FIELD', { field: 'priority', priority: 'LOW' })).toEqual(['pm_work_items.edit']);
        expect(keys('SET_FIELD', { field: 'goal', goalId: 'g' })).toEqual(['pm_work_items.edit', 'pm_goals.view']);
        expect(keys('SET_FIELD', { field: 'goal', goalId: null })).toEqual(['pm_work_items.edit']);
        expect(keys('ASSIGN', { assignee: { kind: 'creator' } })).toEqual(['pm_work_items.assign']);
        expect(keys('ADD_COMMENT', { body: 'x' })).toEqual(['pm_work_items.comment']);
        expect(keys('NOTIFY', { words: 'x', userIds: ['u'] })).toEqual([]);
        expect(keys('CREATE_WORK_ITEM', { projectId: 'p', templateId: 't' })).toEqual(['pm_work_items.create', 'pm_projects.view']);
        expect([conditionKeysFor(null), conditionKeysFor({ assigneeId: ['u'], goalId: [] })]).toEqual([[], []]);
        expect([conditionKeysFor({ goalId: ['g'] }), conditionKeysFor({ initiativeId: ['i'] })]).toEqual([[['pm_goals', 'view']], [['pm_goals', 'view']]]);
    });

    it("never the one an agent or a webhook asks of the rule's saver", () => {
        const action = parseActionConfig('HAND_TO_AGENT', { agentId: 'a', text: 'x' })!;
        expect([actionKeysFor(action), saveKeysFor(action)]).toEqual([[], [['pm_work_items', 'delegate']]]);
        expect(saveKeysFor(parseActionConfig('WEBHOOK', { webhookId: 'w' })!)).toEqual([['pm_integrations', 'manage']]);
        expect(saveKeysFor(parseActionConfig('ADD_COMMENT', { body: 'x' })!)).toEqual([['pm_work_items', 'comment']]);
    });

    it('and no other: the whole set an owner holds is put down to them', () => {
        const owner = withModuleRoles(getPermissionsForRole('OWNER'), { PM: 'OWNER' } as never);
        const held = Object.entries(permissionsHolding(owner, AUTOMATION_READ_KEYS)).flatMap(([domain, actions]) => Object.entries(actions as Record<string, boolean>).filter(([, on]) => on).map(([action]) => `${domain}.${action}`));
        expect(held.sort()).toEqual(['pm_projects.view', 'pm_work_items.view']);
        expect(owner.admin.manage).toBe(true);
    });
});

describe('conditions', () => {
    it("are read as the list's own filters", () => {
        expect([conditionsOf(null), conditionsOf([]), conditionsOf({ assigneeId: [], labelId: 'a' })]).toEqual([null, null, null]);
        expect(conditionsToListQuery(conditionsOf({ assigneeId: ['me', 'none'], due: ['today', 'overdue'], 'cf.f1': ['x', 'y'], q: [''] })!)).toEqual({ assigneeId: 'me,none', due: 'today', customFields: { f1: 'x' }, q: '' });
    });
});

describe("a rule's text and days", () => {
    it('names the item once over, and nothing when there is none', () => {
        const item = { key: 'WEB-1', title: 'Say {state} and {key}', stateName: 'Done' };
        expect(renderPlaceholders('{key}: {title} ({state}) {other}', item)).toBe('WEB-1: Say {state} and {key} (Done) {other}');
        expect(renderPlaceholders('[{key}{title}]', null)).toBe('[]');
    });
    it("counts from the event's day in the deployment's zone", () => {
        expect(dayAfterEvent(new Date('2027-02-27T12:00:00.000Z'), 2)).toBe('2027-03-01');
        expect(dayAfterEvent(new Date('2027-03-01T12:00:00.000Z'), -1)).toBe('2027-02-28');
    });
});

describe('a refusal', () => {
    it("keeps the usecase's named reason, and holds the rule only when something is gone", () => {
        expect(refusalCode(new ConflictError('x', { reason: 'DONE_NEEDS_REVIEW' }))).toBe('DONE_NEEDS_REVIEW');
        expect(refusalCode(new ConflictError('x', { reason: 'not a code' }))).toBe('CONFLICT');
        expect(refusalCode(forbidden('x'))).toBe('NOT_ALLOWED_FOR_AUTOMATION');
        expect(refusalCode(new ValidationError('x'))).toBe('REFUSED');
        expect(refused(new NotFoundError('Label not found', { reason: 'LABEL_NOT_FOUND' }))).toEqual({ status: 'FAILED', code: 'SETTING_GONE', detail: 'Label not found', hold: 'SETTING_GONE' });
    });
    it('of an unexpected kind keeps no word of it', () => {
        expect(refused(new Error('duplicate key value (title)=(Secret)'))).toEqual({ status: 'FAILED', code: 'ACTION_FAILED' });
    });
});

describe('the audit stamp', () => {
    it("marks a rule's work and leaves everybody else's as it was", () => {
        const mark = { ruleId: 'r', executionId: 'x', rootExecutionId: 'x', depth: 0 };
        expect(withAutomationStamp(makeRequestContext('OWNER', { pmAutomation: mark }), { a: 1 })).toEqual({ a: 1, via: 'automation', ruleId: 'r', executionId: 'x' });
        expect(withAutomationStamp(makeRequestContext('OWNER'), { a: 1 })).toEqual({ a: 1 });
    });
});

describe('what is queued', () => {
    it('has ids without colons, a delay only when there is one, and never throws into its caller', async () => {
        const event = (id: string, dueAt: Date | null = null) => ({ id, dueAt });
        expect(await enqueueAutomationEvents('t', [event('e1'), event('e2', new Date(0))])).toBe(2);
        await enqueueAutomationEvents('t', [event('e1')], 7);
        await enqueueChainedRule('t', 'r', 'x', 'next', 0);
        await enqueueChainedRule('t', 'r', 'x', 'otherwise', 2);
        expect(mockEnqueue.mock.calls.map(([, , opts]) => opts)).toEqual([
            { jobId: 'pm-automation-event-e1' },
            { jobId: 'pm-automation-event-e2' },
            { jobId: 'pm-automation-event-e1-7' },
            { jobId: 'pm-automation-chain-x-next' },
            { jobId: 'pm-automation-chain-x-otherwise', delay: 120_000 },
        ]);
        mockEnqueue.mockRejectedValue(new Error('no queue'));
        expect(await enqueueAutomationEvents('t', [event('e1')])).toBe(0);
        await expect(enqueueChainedRule('t', 'r', 'x', 'next', 0)).resolves.toBeUndefined();
    });
});

describe('whom a "Notify" may tell', () => {
    type Keys = { pm_work_items?: boolean; pm_checklists?: boolean; pm_pages?: boolean; pm_intake?: boolean; pm_cycles?: boolean; pm_projects?: boolean };
    const holder = (keys: Keys) => Object.fromEntries(['pm_work_items', 'pm_checklists', 'pm_pages', 'pm_intake', 'pm_cycles', 'pm_projects'].map((d) => [d, { view: keys[d as keyof Keys] === true }])) as never;
    const about = (entityType: string, withItem: boolean) =>
        noticeAbout({ event: { entityType, entityId: 'e1', projectId: 'p1' } } as never, withItem ? { id: 'i1', key: 'WEB-1', projectId: 'p1' } : null);
    /** `[event's entity, has an item, holds every key named and no other, may be told]` */
    const cases: Array<[string, boolean, Keys, boolean]> = [
        ['WorkItem', true, { pm_work_items: true }, true],
        ['WorkItem', false, { pm_checklists: true }, false],
        ['ChecklistRecord', false, { pm_checklists: true }, true],
        ['ChecklistRecord', false, { pm_work_items: true }, false],
        ['ChecklistRecord', true, { pm_work_items: true }, false],
        ['ChecklistRecord', true, { pm_checklists: true }, false],
        ['ChecklistRecord', true, { pm_checklists: true, pm_work_items: true }, true],
        ['Page', false, { pm_pages: true }, true],
        ['Page', false, { pm_work_items: true }, false],
        ['IntakeRequest', false, { pm_intake: true }, true],
        ['Cycle', false, { pm_cycles: true }, true],
        ['Milestone', false, { pm_projects: true }, true],
        ['PmAutomationRule', false, { pm_projects: true }, true],
        ['PmAutomationRule', false, { pm_work_items: true }, false],
    ];
    it("asks each person for the key of what the event is about, a checklist's for checklists", () => {
        expect(cases.filter(([entityType, withItem, keys, expected]) => about(entityType, withItem).may(holder(keys)) !== expected)).toEqual([]);
        expect(about('ChecklistRecord', true)).toMatchObject({ what: 'workItem', id: 'i1', path: '/pm/work-items/WEB-1' });
        expect(about('ChecklistRecord', false)).toMatchObject({ what: 'ruleWords', id: 'e1', path: null });
    });
});
