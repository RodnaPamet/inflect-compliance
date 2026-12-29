/**
 * A rule in words (Islestone module A35e; `components/pm/automations/rule-words.ts`,
 * adapted from Islestone's `rule-words.ts` and its test, sub-phase 5.1b, same
 * licensor): the trigger, its filter, the action and the keys as a person reads
 * them, in both languages, with every record named and never shown by its id;
 * and copy for every event, field, value, action and key the module knows.
 */
import { conditionCount, actionWords, fieldKind, filterWords, keyWords, scheduleWords, statusKey, triggerWords, type RuleNames } from '@/components/pm/automations/rule-words';
import { AUTOMATION_ACTION_TYPES } from '@/lib/pm/automation/action-config';
import { AUTOMATION_ACTION_KEYS, AUTOMATION_READ_KEYS, conditionKeysFor, DELEGATE_SAVE_KEY, INTEGRATIONS_SAVE_KEY } from '@/lib/pm/automation/action-keys';
import { AUTOMATION_EVENT_FIELDS } from '@/lib/pm/automation/event-fields';
import { AUTOMATION_EVENT_NAMES } from '@/lib/pm/automation/events';
import { FILTER_OPERATORS } from '@/lib/pm/automation/filters';
import { keyName, SET_FIELD_NAMES } from '@/lib/pm/automation/rule-draft';

import { pmIntlMock } from '../../helpers/pm-intl-mock';
import bg from '../../../messages/bg.json';
import en from '../../../messages/en.json';

const words = (locale: 'en' | 'bg') => pmIntlMock(() => locale).useTranslations('modules.pm.automations');
const t = words('en');

const KNOWN: Record<string, string> = { p1: 'Bridge', s1: 'Done', u1: 'Ana', l1: 'Site team', la: 'urgent', lb: 'later', g1: 'Launch', m1: 'Handover', c1: 'Week 3', tm: 'Civil', ty: 'Task', r2: 'Next one', w1: 'Site log', a1: 'Helper' };
const nameOf = (id: string): string | undefined => KNOWN[id];
const NAMES: RuleNames = { project: nameOf, team: nameOf, type: nameOf, state: nameOf, label: nameOf, cycle: nameOf, milestone: nameOf, goal: nameOf, person: nameOf, firm: nameOf, list: nameOf, rule: nameOf, webhook: nameOf, chatChannel: (id) => (id === 'c1' ? '#site' : undefined), agent: nameOf };

describe('the trigger and its filter', () => {
    it('names the event, and an unknown one as it is', () => {
        expect(triggerWords(t, 'COMMENT_ADDED')).toBe('A comment is added to a work item');
        expect(triggerWords(t, 'GONE_EVENT')).toBe('GONE_EVENT');
    });

    it('reads a condition with its field, its operator and the names of its values', () => {
        const filter = {
            logic: 'AND',
            conditions: [
                { field: 'toStateId', operator: 'eq', value: 's1' },
                { field: 'toCategory', operator: 'in', value: ['DONE', 'CANCELLED'] },
                { field: 'projectId', operator: 'neq', value: 'gone' },
                { field: 'roundNumber', operator: 'gt', value: 2 },
            ],
        };
        expect(filterWords(t, filter, NAMES)).toEqual(['To state is Done', 'To category is one of Done, Cancelled', 'Project is not something no longer there', 'Round number is more than 2']);
        expect(filterWords(words('bg'), filter, NAMES).at(1)).toBe('Към категория е едно от Готови, Отменени');
    });

    it('names the firm an item began or stopped to wait on (8.4h)', () => {
        const filter = { logic: 'AND', conditions: [{ field: 'toFirmId', operator: 'eq', value: 'f1' }] };
        const names: RuleNames = { ...NAMES, firm: (id) => (id === 'f1' ? 'Acme' : undefined) };
        expect(fieldKind('fromFirmId')).toEqual(fieldKind('toFirmId'));
        expect([filterWords(t, filter, names), filterWords(words('bg'), filter, names)]).toEqual([['To firm is Acme'], ['Към фирма е Acme']]);
        expect(filterWords(t, { ...filter, conditions: [{ field: 'fromFirmId', operator: 'eq', value: 'gone' }] }, names)).toEqual(['From firm is something no longer there']);
    });

    it('counts a group it cannot read out, and says when a filter cannot be read', () => {
        expect(filterWords(t, { logic: 'OR', conditions: [{ field: 'result', operator: 'eq', value: 'FAILED' }] }, NAMES)).toEqual(['1 condition in groups (set through the API)']);
        expect(filterWords(t, { no: 'filter' }, NAMES)).toEqual(['A filter that cannot be read']);
        expect(filterWords(t, null, NAMES)).toEqual([]);
    });
});

describe('a rule on its own date or schedule', () => {
    it.each<[Parameters<typeof scheduleWords>[1]['scheduleConfig'], string | null, string | null]>([
        [null, null, null],
        [{ kind: 'DATE', offsetDays: 0 }, 'On the day', 'В същия ден'],
        [{ kind: 'DATE', offsetDays: -1 }, '1 day before', '1 ден преди това'],
        [{ kind: 'DATE', offsetDays: 3 }, '3 days after', '3 дни след това'],
        [{ kind: 'RECURRING', frequency: 'DAILY', time: '09:00' }, 'Every day at 09:00', 'Всеки ден в 09:00'],
        [{ kind: 'RECURRING', frequency: 'WORKING_DAYS', time: '09:00' }, 'Every working day at 09:00', 'Всеки работен ден в 09:00'],
        [{ kind: 'RECURRING', frequency: 'WEEKLY', time: '08:30', weekdays: [1, 3] }, 'Every Monday, Wednesday at 08:30', 'Седмично: всеки понеделник, всяка сряда в 08:30'],
        [{ kind: 'RECURRING', frequency: 'MONTHLY', time: '09:00', dayOfMonth: 5 }, 'On day 5 of each month at 09:00', 'Всеки месец на 5 число в 09:00'],
        [{ kind: 'RECURRING', frequency: 'MONTHLY', time: '09:00', dayOfMonth: 'LAST' }, 'On the last day of each month at 09:00', 'В последния ден от всеки месец в 09:00'],
    ])('%j reads as a sentence in both languages', (scheduleConfig, inEnglish, inBulgarian) => {
        expect([scheduleWords(t, { scheduleConfig }), scheduleWords(words('bg'), { scheduleConfig })]).toEqual([inEnglish, inBulgarian]);
    });
});

describe('the action', () => {
    it.each<[Parameters<typeof actionWords>[1], string]>([
        [{ actionType: 'NOTIFY', actionConfig: { words: 'x', roles: ['ASSIGNEE'], userIds: ['u1'], recipientListIds: ['l1'] } }, 'Notify the assignee, Ana, Site team'],
        [{ actionType: 'NOTIFY', actionConfig: { words: 'x', userIds: ['u1'], chatChannelIds: ['c1', 'gone'] } }, 'Notify Ana and post to #site, a Slack channel'],
        [{ actionType: 'NOTIFY', actionConfig: { words: 'x', chatChannelIds: ['c1'] } }, 'Post to #site'],
        [{ actionType: 'CREATE_WORK_ITEM', actionConfig: { projectId: 'p1', typeId: 'ty', title: 'Follow up' } }, 'Create "Follow up" in Bridge'],
        [{ actionType: 'CREATE_WORK_ITEM', actionConfig: { projectId: 'p1', templateId: 'tpl' } }, 'Create a work item from a template in Bridge'],
        [{ actionType: 'SET_FIELD', actionConfig: { field: 'state', stateId: 's1' } }, 'Set the state to Done'],
        [{ actionType: 'SET_FIELD', actionConfig: { field: 'priority', priority: 'URGENT' } }, 'Set the priority to Urgent'],
        [{ actionType: 'SET_FIELD', actionConfig: { field: 'dueDate', value: { offsetDays: 3 } } }, 'Set the due date to 3 days after the event'],
        [{ actionType: 'SET_FIELD', actionConfig: { field: 'startDate', value: { offsetDays: -1 } } }, 'Set the start date to 1 day before the event'],
        [{ actionType: 'SET_FIELD', actionConfig: { field: 'dueDate', value: { date: null } } }, 'Clear the due date'],
        [{ actionType: 'SET_FIELD', actionConfig: { field: 'labels', add: ['la'], remove: [] } }, 'Add labels urgent'],
        [{ actionType: 'SET_FIELD', actionConfig: { field: 'labels', add: ['la'], remove: ['lb'] } }, 'Add labels urgent; remove labels later'],
        [{ actionType: 'SET_FIELD', actionConfig: { field: 'cycle', cycleId: null } }, 'Clear the cycle'],
        [{ actionType: 'SET_FIELD', actionConfig: { field: 'goal', goalId: 'gone' } }, 'Set the goal to something no longer there'],
        [{ actionType: 'ASSIGN', actionConfig: { assignee: { kind: 'member', userId: 'u1' } } }, 'Assign to Ana'],
        [{ actionType: 'ASSIGN', actionConfig: { assignee: { kind: 'creator' } } }, "Assign to the item's creator"],
        [{ actionType: 'ASSIGN', actionConfig: { assignee: { kind: 'nobody' } } }, 'Unassign'],
        [{ actionType: 'ADD_COMMENT', actionConfig: { body: 'Hello' } }, 'Add a comment'],
        [{ actionType: 'ADD_REVIEW_STEP', actionConfig: { name: 'Safety', mode: 'ALL', dueInWorkingDays: 1, memberIds: ['u1'], recipientListIds: ['l1'] } }, 'Add the review step "Safety" for Ana, Site team, due in 1 working day'],
        [{ actionType: 'WEBHOOK', actionConfig: { webhookId: 'w1' } }, 'Call the webhook Site log'],
        [{ actionType: 'WEBHOOK', actionConfig: { webhookId: 'unread' } }, 'Call a webhook'],
        [{ actionType: 'HAND_TO_AGENT', actionConfig: { agentId: 'a1', text: 'Check it' } }, 'Hand the item to the agent Helper'],
        [{ actionType: 'HAND_TO_AGENT', actionConfig: { agentId: 'gone', text: 'Check it' } }, 'Hand the item to an agent that is no longer registered'],
        [{ actionType: 'ASSIGN', actionConfig: { nonsense: true } }, 'An action that cannot be read'],
    ])('%j reads "%s"', (rule, sentence) => {
        expect(actionWords(t, rule, NAMES)).toBe(sentence);
    });
});

describe('the rest of a rule', () => {
    it('counts the conditions that hold a value, and reads "On hold" before "On"', () => {
        expect(conditionCount({ priority: ['HIGH'], labelId: [] })).toBe(1);
        expect(conditionCount(null)).toBe(0);
        expect(statusKey({ status: 'ENABLED', held: null })).toBe('ENABLED');
        expect(statusKey({ status: 'ENABLED', held: { at: '2026-12-01T00:00:00.000Z', reason: 'SETTING_GONE' } })).toBe('held');
    });

    it('says what a key lets one do', () => {
        expect(keyWords(t, ['pm_work_items.edit', 'pm_goals.view'])).toBe('change work items, see goals');
        expect(keyWords(words('bg'), ['pm_work_items.assign'])).toBe('възлага работни елементи');
    });
});

describe('the copy is whole', () => {
    const missing = (tree: Record<string, unknown>, keys: readonly string[]) => keys.filter((k) => typeof tree[k] !== 'string');
    const fields = [...new Set(AUTOMATION_EVENT_NAMES.flatMap((e) => AUTOMATION_EVENT_FIELDS[e]))];
    const values = fields.flatMap((f) => {
        const kind = fieldKind(f);
        return Array.isArray(kind) ? (kind as readonly string[]) : [];
    });
    const keys = [...AUTOMATION_READ_KEYS, ...Object.values(AUTOMATION_ACTION_KEYS).flat(), INTEGRATIONS_SAVE_KEY, DELEGATE_SAVE_KEY, ...conditionKeysFor({ goalId: ['any'] })].map((k) => keyName(k).replace('.', '_'));

    it.each([['en', en.modules.pm.automations] as const, ['bg', bg.modules.pm.automations] as const])('%s has words for every event, field, value, operator, action, field to set and key', (_locale, tree) => {
        expect(missing(tree.events, AUTOMATION_EVENT_NAMES)).toEqual([]);
        expect(missing(tree.fields, fields)).toEqual([]);
        expect(missing(tree.values, values)).toEqual([]);
        expect(missing(tree.operators, FILTER_OPERATORS)).toEqual([]);
        expect(missing(tree.actions, AUTOMATION_ACTION_TYPES)).toEqual([]);
        expect(missing(tree.setFields, SET_FIELD_NAMES)).toEqual([]);
        expect(missing(tree.keyWords, keys)).toEqual([]);
        expect(values.length).toBeGreaterThan(0);
    });

    it.each([['en', en.modules.pm.automations.reason] as const, ['bg', bg.modules.pm.automations.reason] as const])('%s says why an item was not handed to an agent', (_locale, reasons) => {
        const codes = ['DELEGATE_ASKER_GONE', 'DELEGATE_ITEM_NOT_SEEN', 'DELEGATE_AT_WORK', 'DELEGATE_NEEDS_ASSIGNEE', 'DELEGATE_ITEM_CLOSED', 'DELEGATE_NOT_AVAILABLE', 'DELEGATE_NOT_STARTED'];
        expect(missing(reasons, codes)).toEqual([]);
    });

    it('has words for no field an event no longer carries', () => {
        const known = new Set<string>(fields);
        expect(Object.keys(en.modules.pm.automations.fields).filter((f) => !known.has(f))).toEqual([]);
    });
});
