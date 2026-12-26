/**
 * The rule builder's draft (Islestone module A35e; Islestone's
 * `tests/unit/automation/rule-draft.test.ts`, sub-phase 5.1b, same licensor): a
 * saved rule read into the form and back into the body the routes take,
 * unchanged; every action the form makes parses against the server's own
 * schemas; an OR or nested filter is kept as it is; the form's own refusals; the
 * keys a saver lacks; and the template library's rules, in both languages.
 */
import { CreateAutomationRuleSchema } from '@/app-layer/schemas/pm/automation.schemas';
import { scanInjection } from '@/app-layer/ai/guard/injection-scanner';
import { automationPageAffordances } from '@/app-layer/policies/pm/automation';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { parseActionConfig } from '@/lib/pm/automation/action-config';
import { actionConfigOf, draftFromRule, draftKeys, draftProblems, draftToBody, emptyDraft, TEXT_PLACEHOLDERS, type RuleDraft } from '@/lib/pm/automation/rule-draft';
import { AUTOMATION_TEMPLATES, draftFromTemplate } from '@/lib/pm/automation/templates';
import { triggerHasItem, triggerRunsOnItem } from '@/lib/pm/automation/trigger-item';
import type { AutomationRuleData } from '@/lib/pm/automation/types';

import { pmIntlMock } from '../../helpers/pm-intl-mock';
import bg from '../../../messages/bg.json';
import en from '../../../messages/en.json';

const rule = (over: Partial<AutomationRuleData> = {}): AutomationRuleData => ({
    id: 'r1',
    projectId: 'p1',
    name: 'Escalate',
    description: 'When it moves to Done',
    status: 'ENABLED',
    held: null,
    triggerEvent: 'WORK_ITEM_STATE_CHANGED',
    triggerFilter: { logic: 'AND', conditions: [{ field: 'toCategory', operator: 'in', value: ['DONE', 'CANCELLED'] }] },
    conditions: { priority: ['HIGH'] },
    scheduleConfig: null,
    nextFireAt: null,
    actionType: 'SET_FIELD',
    actionConfig: { field: 'dueDate', value: { offsetDays: 3 } },
    asksAsUserId: null,
    agent: null,
    nextRuleId: 'r2',
    elseRuleId: null,
    nextRuleDelayMinutes: 10,
    timeoutMinutes: 20,
    priority: 5,
    consecutiveFailures: 0,
    version: 4,
    lastExecutedAt: null,
    createdByUserId: 'u1',
    updatedByUserId: 'u1',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...over,
});

describe('a saved rule through the form', () => {
    it('comes back as the same body', () => {
        const r = rule();
        const body = draftToBody(draftFromRule(r), { includeProject: true });
        expect(body).toEqual({
            name: 'Escalate',
            description: 'When it moves to Done',
            projectId: 'p1',
            triggerEvent: 'WORK_ITEM_STATE_CHANGED',
            triggerFilter: r.triggerFilter,
            conditions: { priority: ['HIGH'] },
            scheduleConfig: null,
            actionType: 'SET_FIELD',
            actionConfig: { field: 'dueDate', value: { offsetDays: 3 } },
            nextRuleId: 'r2',
            elseRuleId: null,
            nextRuleDelayMinutes: 10,
            timeoutMinutes: 20,
            priority: 5,
            status: 'ENABLED',
        });
        expect(CreateAutomationRuleSchema.safeParse(body).success).toBe(true);
    });

    it('never sends the project when a rule is changed (it cannot move)', () => {
        expect(draftToBody(draftFromRule(rule()), { includeProject: false })).not.toHaveProperty('projectId');
    });

    it('keeps an OR or nested filter it cannot show, unchanged', () => {
        const nested = { logic: 'OR', conditions: [{ field: 'priority', operator: 'eq', value: 'HIGH' }, { logic: 'AND', conditions: [] }] };
        const d = draftFromRule(rule({ triggerFilter: nested }));
        expect(d.filterKept).toEqual(nested);
        expect(d.filterRows).toEqual([]);
        expect(draftToBody(d, { includeProject: false }).triggerFilter).toBe(nested);
    });

    it.each<[AutomationRuleData['actionType'], unknown]>([
        ['NOTIFY', { words: 'Hi {key}', userIds: ['u1'], recipientListIds: ['l1'], roles: ['ASSIGNEE', 'WATCHERS'], chatChannelIds: [] }],
        ['NOTIFY', { words: 'New: {key}', userIds: [], recipientListIds: [], roles: [], chatChannelIds: ['c1', 'c2'] }],
        ['CREATE_WORK_ITEM', { projectId: 'p1', typeId: 't1', title: 'Follow up {key}', priority: 'HIGH', labelIds: ['a'], dueInDays: 2, asSubItem: true }],
        ['CREATE_WORK_ITEM', { projectId: 'p1', templateId: 'tpl1' }],
        ['SET_FIELD', { field: 'state', stateId: 's1' }],
        ['SET_FIELD', { field: 'priority', priority: 'URGENT' }],
        ['SET_FIELD', { field: 'startDate', value: { date: '2026-12-24' } }],
        ['SET_FIELD', { field: 'dueDate', value: { date: null } }],
        ['SET_FIELD', { field: 'labels', add: ['a'], remove: ['b'] }],
        ['SET_FIELD', { field: 'cycle', cycleId: null }],
        ['SET_FIELD', { field: 'milestone', milestoneId: 'm1' }],
        ['SET_FIELD', { field: 'goal', goalId: 'g1' }],
        ['SET_FIELD', { field: 'waitingOn', userId: 'u2' }],
        ['SET_FIELD', { field: 'customField', fieldId: 'f1', value: ['o1', 'o2'] }],
        ['ASSIGN', { assignee: { kind: 'member', userId: 'u1' } }],
        ['ASSIGN', { assignee: { kind: 'creator' } }],
        ['ASSIGN', { assignee: { kind: 'nobody' } }],
        ['ADD_COMMENT', { body: 'Returned: {title}' }],
        ['ADD_REVIEW_STEP', { name: 'Safety', mode: 'ANY', dueInWorkingDays: 5, memberIds: ['u1'], recipientListIds: ['l1'] }],
        ['WEBHOOK', { webhookId: 'w1' }],
        ['HAND_TO_AGENT', { agentId: 'a1', text: 'Check the drawings, then say what is missing.' }],
    ])('reads the %s it writes: %j', (actionType, actionConfig) => {
        const parsed = parseActionConfig(actionType, actionConfig);
        expect(parsed).not.toBeNull();
        expect(actionConfigOf(draftFromRule(rule({ actionType, actionConfig })))).toEqual(parsed?.config);
    });
});

describe('a rule on its own date or schedule', () => {
    const timed = (over: Partial<AutomationRuleData>) => draftFromRule(rule({ projectId: null, triggerFilter: null, conditions: null, actionType: 'NOTIFY', actionConfig: { words: 'x', userIds: ['u1'], recipientListIds: [], roles: [] }, ...over }));

    it.each<[AutomationRuleData['triggerEvent'], NonNullable<AutomationRuleData['scheduleConfig']>]>([
        ['WORK_ITEM_DUE', { kind: 'DATE', offsetDays: -3 }],
        ['MILESTONE_DUE', { kind: 'DATE', offsetDays: 0 }],
        ['CYCLE_STARTED', { kind: 'DATE', offsetDays: 2 }],
        ['RULE_SCHEDULE_FIRED', { kind: 'RECURRING', frequency: 'DAILY', time: '09:00' }],
        ['RULE_SCHEDULE_FIRED', { kind: 'RECURRING', frequency: 'WORKING_DAYS', time: '16:45' }],
        ['RULE_SCHEDULE_FIRED', { kind: 'RECURRING', frequency: 'WEEKLY', time: '08:30', weekdays: [1, 5] }],
        ['RULE_SCHEDULE_FIRED', { kind: 'RECURRING', frequency: 'MONTHLY', time: '09:00', dayOfMonth: 28 }],
        ['RULE_SCHEDULE_FIRED', { kind: 'RECURRING', frequency: 'MONTHLY', time: '09:00', dayOfMonth: 'LAST' }],
    ])('%s comes back with the schedule it had: %j', (triggerEvent, scheduleConfig) => {
        const d = timed({ triggerEvent, scheduleConfig });
        const body = draftToBody(d, { includeProject: true });
        expect([body.scheduleConfig, draftProblems(d)]).toEqual([scheduleConfig, []]);
        expect(CreateAutomationRuleSchema.safeParse(body).success).toBe(true);
    });

    it('sends none for a change, whatever the form still holds', () => {
        const d = timed({ triggerEvent: 'WORK_ITEM_DUE', scheduleConfig: { kind: 'DATE', offsetDays: -3 } });
        expect(draftToBody({ ...d, triggerEvent: 'WORK_ITEM_CREATED' }, { includeProject: false }).scheduleConfig).toBeNull();
    });

    it('asks how many days, never reading none as "on the day", and for a day of the week', () => {
        const due = timed({ triggerEvent: 'WORK_ITEM_DUE', scheduleConfig: { kind: 'DATE', offsetDays: -3 } });
        const asked = ['', '0', '366', '365'].map((days) => draftProblems({ ...due, schedule: { ...due.schedule, days } }));
        expect(asked).toEqual([['schedule'], ['schedule'], ['schedule'], []]);
        const weekly = timed({ triggerEvent: 'RULE_SCHEDULE_FIRED', scheduleConfig: { kind: 'RECURRING', frequency: 'WEEKLY', time: '08:30', weekdays: [1] } });
        expect(draftProblems({ ...weekly, schedule: { ...weekly.schedule, weekdays: [] } })).toEqual(['schedule']);
    });
});

describe("the form's own checks", () => {
    const named = (over: Partial<RuleDraft>): RuleDraft => ({ ...emptyDraft(), name: 'x', ...over });

    it('asks for a name, a trigger and an action that parses', () => {
        expect(draftProblems(emptyDraft())).toEqual(['name', 'trigger', 'action']);
    });

    it('refuses conditions, item actions and item roles on a trigger with no item', () => {
        expect(draftProblems(named({ triggerEvent: 'CYCLE_COMPLETED', conditions: { priority: ['HIGH'] }, actionType: 'ASSIGN', assign: { kind: 'creator', userId: '' } }))).toEqual(['conditionsNeedItem', 'actionNeedsItem']);
        expect(draftProblems(named({ triggerEvent: 'CYCLE_COMPLETED', notify: { words: 'Done', userIds: [], recipientListIds: [], roles: ['ASSIGNEE'], chatChannelIds: [] } }))).toEqual(['rolesNeedItem']);
    });

    it("refuses on a project's rule what only the workspace's may have", () => {
        const people = { words: 'Done', userIds: ['u1'], recipientListIds: [], roles: [], chatChannelIds: [] };
        expect(draftProblems(named({ projectId: 'p1', triggerEvent: 'CYCLE_COMPLETED', notify: people }))).toEqual(['triggerNeedsWorkspace']);
        expect(draftProblems(named({ projectId: 'p1', triggerEvent: 'CYCLE_STARTED', notify: people }))).toEqual(['triggerNeedsWorkspace']);
        const elsewhere = { ...emptyDraft().createItem, projectId: 'p2', typeId: 't1', title: 'Next' };
        expect(draftProblems(named({ projectId: 'p1', triggerEvent: 'WORK_ITEM_CREATED', actionType: 'CREATE_WORK_ITEM', createItem: elsewhere }))).toEqual(['createElsewhere']);
        expect(draftProblems(named({ projectId: null, triggerEvent: 'WORK_ITEM_CREATED', actionType: 'CREATE_WORK_ITEM', createItem: elsewhere }))).toEqual([]);
    });

    it('names the keys the action needs, and every key a save asks that the saver lacks', () => {
        const reads = ['pm_work_items.view', 'pm_projects.view'];
        const goal = draftFromRule(rule({ actionConfig: { field: 'goal', goalId: 'g1' } }));
        expect(draftKeys(goal, [...reads, 'pm_work_items.edit'])).toEqual({ needs: ['pm_work_items.edit', 'pm_goals.view'], missing: ['pm_goals.view'] });
        expect(draftKeys(goal, [...reads, 'pm_work_items.edit', 'pm_goals.view']).missing).toEqual([]);
        const notice = draftFromRule(rule({ actionType: 'NOTIFY', actionConfig: { words: 'x', roles: ['ASSIGNEE'] }, conditions: { goalId: ['g1'] } }));
        expect(draftKeys(notice, reads)).toEqual({ needs: [], missing: ['pm_goals.view'] });
        // A webhook asks its saver for the right to manage webhooks, which the rule never acts with.
        const calls = draftFromRule(rule({ actionType: 'WEBHOOK', actionConfig: { webhookId: 'w1' }, conditions: null }));
        expect(draftKeys(calls, reads)).toEqual({ needs: [], missing: ['pm_integrations.manage'] });
        // An agent asks for the right to hand it work, which the rule never acts with either.
        const hands = draftFromRule(rule({ actionType: 'HAND_TO_AGENT', actionConfig: { agentId: 'a1', text: 'Check it' }, conditions: null }));
        expect(draftKeys(hands, reads)).toEqual({ needs: [], missing: ['pm_work_items.delegate'] });
        expect(draftKeys(hands, [...reads, 'pm_work_items.delegate']).missing).toEqual([]);
    });

    it('runs on an item only for a trigger about the item itself, and has an item for a comment', () => {
        expect(triggerRunsOnItem('WORK_ITEM_CREATED')).toBe(true);
        expect(triggerRunsOnItem('COMMENT_ADDED')).toBe(false);
        expect(triggerHasItem('COMMENT_ADDED')).toBe(true);
        expect(triggerHasItem('PAGE_EDITED')).toBe(false);
        expect(triggerHasItem('NOT_AN_EVENT')).toBe(false);
    });
});

describe('what the pages offer', () => {
    const viewer = (role: 'OWNER' | 'ADMIN' | 'MEMBER' | 'GUEST') => automationPageAffordances({ appPermissions: withModuleRoles(getPermissionsForRole('READER'), { PM: role }) });

    it('lets Owners and Admins make rules with every key one may need, and Members read them', () => {
        const every = ['pm_goals.view', 'pm_integrations.manage', 'pm_projects.view', 'pm_work_items.assign', 'pm_work_items.comment', 'pm_work_items.create', 'pm_work_items.delegate', 'pm_work_items.edit', 'pm_work_items.view'];
        const owner = viewer('OWNER');
        expect({ manage: owner.manage, held: [...owner.heldKeys].sort() }).toEqual({ manage: true, held: every });
        expect(viewer('ADMIN').manage).toBe(true);
        expect(viewer('MEMBER').manage).toBe(false);
        expect(viewer('GUEST').manage).toBe(false);
    });
});

describe('the template library', () => {
    const words = { en: en.modules.pm.automations.templates.items, bg: bg.modules.pm.automations.templates.items };
    const cases = (['en', 'bg'] as const).flatMap((locale) => AUTOMATION_TEMPLATES.map((template) => [locale, template.id, template] as const));

    it.each(cases)('%s: %s makes a rule the server takes, on a trigger the engine hears', (locale, id, template) => {
        const t = pmIntlMock(() => locale).useTranslations('modules.pm.automations.templates.items');
        const text = t(`${id}.text`, TEXT_PLACEHOLDERS);
        const made = draftFromTemplate(template, { name: t(`${id}.name`), description: t(`${id}.description`), text }, ['type-q']);
        // One for questions runs on the types it was given, and every other as it says itself.
        expect(made.conditions).toEqual(template.forQuestions ? { typeId: ['type-q'] } : (template.conditions ?? {}));
        // The two that post to a Slack channel ask for one first, and the two that hand the item over for their agent; the words are the template's own already.
        const placed = template.asksAgent ? made.handToAgent.text : template.asksChannel ? made.notify.words : text;
        expect([draftProblems(made), placed]).toEqual([template.asksChannel ? ['chatChannel'] : template.asksAgent ? ['agent'] : [], text]);
        const draft: RuleDraft = template.asksChannel
            ? { ...made, notify: { ...made.notify, chatChannelIds: ['c1'] } }
            : template.asksAgent
              ? { ...made, handToAgent: { ...made.handToAgent, agentId: 'a1' } }
              : made;
        expect(draftProblems(draft)).toEqual([]);
        const body = draftToBody(draft, { includeProject: true });
        expect(CreateAutomationRuleSchema.safeParse(body).success).toBe(true);
        expect({ status: body.status, projectId: body.projectId }).toEqual({ status: 'DRAFT', projectId: null });
        expect(body.scheduleConfig).toEqual(template.schedule ?? null);
        // An agent's task takes none: an item's title is other people's words.
        if (template.asksAgent) expect(text).not.toContain('{');
        // And it starts a run, so it is one the guard lets through.
        if (template.asksAgent) expect(scanInjection(text).verdict).toBe('clean');
        // The placeholders reach the engine as it reads them, never filled in by the page.
        expect(text.replace(/\{(key|title|state)\}/g, '')).not.toContain('{');
    });

    it('has one set of words per template in each language, and no more', () => {
        const ids = AUTOMATION_TEMPLATES.map((t) => t.id).sort();
        expect(Object.keys(words.en).sort()).toEqual(ids);
        expect(Object.keys(words.bg).sort()).toEqual(ids);
    });

    it("keeps the item's placeholders in a notice's words", () => {
        expect(words.en.commentToAssignee.text).toContain('{key}');
        expect(words.bg.commentToAssignee.text).toContain('{key}');
    });
});
