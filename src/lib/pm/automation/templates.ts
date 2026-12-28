/**
 * The template library (Islestone modules A35e, A38e and 6.3d; Islestone's
 * `lib/automation/templates.ts`, sub-phases 5.1b and 5.4b, same licensor): rules a
 * person starts from. A template fills the builder; the person completes it and
 * saves it as a draft or on, so choosing one creates nothing. Each names only an
 * emitted trigger and recipients by role, so it needs no id a workspace may lack,
 * but for the two that post to a Slack channel and the two that hand the item to
 * an agent, whose drafts ask for it; a unit test parses every template's action, in
 * both languages, against the server's schemas (those four's once it is chosen).
 */
import type { AutomationActionConfig, NotifyRole } from './action-config';
import type { AutomationEventName } from './events';
import type { FilterCondition } from './filters';
import { draftFromRule, type RuleDraft } from './rule-draft';
import type { ScheduleConfig } from './schedule';

export const AUTOMATION_TEMPLATE_CATEGORIES = ['notices', 'channels', 'assignment', 'agents', 'reviews', 'checklists'] as const;
export type AutomationTemplateCategory = (typeof AUTOMATION_TEMPLATE_CATEGORIES)[number];

export type AutomationTemplateId = 'commentToAssignee' | 'cancelledToWatchers' | 'urgentToAssignee' | 'newItemsToChannel' | 'doneToChannel' | 'unassignedToCreator' | 'dueToAgent' | 'questionToAgent' | 'reviewReturnedComment' | 'failedCheckComment';

export interface AutomationTemplate {
    id: AutomationTemplateId;
    category: AutomationTemplateCategory;
    triggerEvent: AutomationEventName;
    filter: readonly FilterCondition[];
    conditions: Readonly<Record<string, readonly string[]>> | null;
    /** When a trigger of the rule's own schedule fires. */
    schedule?: ScheduleConfig;
    /** The action, its words or comment being the template's own message, already in the reader's language. */
    action: (text: string) => AutomationActionConfig;
    /** It posts to a Slack channel, which the person chooses: until then its action is not one the server takes. */
    asksChannel?: true;
    /** It hands the item to an agent, which the person chooses the same way (6.3d). */
    asksAgent?: true;
    /**
     * It runs on questions alone (7.8b): on the types whose field set shows the
     * answer, which are the workspace's own, so whoever draws the library names them,
     * and offers it to a workspace that has one.
     */
    forQuestions?: true;
}

const tell = (roles: NotifyRole[]) => (words: string): AutomationActionConfig => ({ actionType: 'NOTIFY', config: { words, userIds: [], recipientListIds: [], roles, chatChannelIds: [] } });
const say = (body: string): AutomationActionConfig => ({ actionType: 'ADD_COMMENT', config: { body } });

export const AUTOMATION_TEMPLATES: readonly AutomationTemplate[] = [
    { id: 'commentToAssignee', category: 'notices', triggerEvent: 'COMMENT_ADDED', filter: [], conditions: null, action: tell(['ASSIGNEE']) },
    {
        id: 'cancelledToWatchers',
        category: 'notices',
        triggerEvent: 'WORK_ITEM_STATE_CHANGED',
        filter: [{ field: 'toCategory', operator: 'eq', value: 'CANCELLED' }],
        conditions: null,
        action: tell(['WATCHERS', 'CREATOR']),
    },
    {
        id: 'urgentToAssignee',
        category: 'notices',
        triggerEvent: 'WORK_ITEM_CREATED',
        filter: [{ field: 'priority', operator: 'eq', value: 'URGENT' }],
        conditions: null,
        action: tell(['ASSIGNEE', 'WATCHERS']),
    },
    { id: 'newItemsToChannel', category: 'channels', triggerEvent: 'WORK_ITEM_CREATED', filter: [], conditions: null, action: tell([]), asksChannel: true },
    {
        id: 'doneToChannel',
        category: 'channels',
        triggerEvent: 'WORK_ITEM_STATE_CHANGED',
        filter: [{ field: 'toCategory', operator: 'eq', value: 'DONE' }],
        conditions: null,
        action: tell([]),
        asksChannel: true,
    },
    {
        id: 'unassignedToCreator',
        category: 'assignment',
        triggerEvent: 'WORK_ITEM_CREATED',
        filter: [],
        conditions: { assigneeId: ['none'] },
        action: () => ({ actionType: 'ASSIGN', config: { assignee: { kind: 'creator' } } }),
    },
    {
        id: 'dueToAgent',
        category: 'agents',
        triggerEvent: 'WORK_ITEM_DUE',
        filter: [],
        conditions: null,
        schedule: { kind: 'DATE', offsetDays: -2 },
        action: (text) => ({ actionType: 'HAND_TO_AGENT', config: { agentId: '', text } }),
        asksAgent: true,
    },
    {
        id: 'questionToAgent',
        category: 'agents',
        triggerEvent: 'WORK_ITEM_CREATED',
        filter: [],
        conditions: null,
        action: (text) => ({ actionType: 'HAND_TO_AGENT', config: { agentId: '', text } }),
        asksAgent: true,
        forQuestions: true,
    },
    { id: 'reviewReturnedComment', category: 'reviews', triggerEvent: 'REVIEW_ROUND_RETURNED', filter: [], conditions: null, action: say },
    {
        id: 'failedCheckComment',
        category: 'checklists',
        triggerEvent: 'CHECK_RESULT_RECORDED',
        filter: [{ field: 'result', operator: 'eq', value: 'FAILED' }],
        conditions: null,
        action: say,
    },
];

/** The builder's draft a template starts: a draft, the workspace's, with the template's words, on `questionTypeIds` where it is for questions. */
export function draftFromTemplate(template: AutomationTemplate, texts: { name: string; description: string; text: string }, questionTypeIds: readonly string[] = []): RuleDraft {
    const { actionType, config } = template.action(texts.text);
    const at = new Date(0).toISOString();
    const draft = draftFromRule({
        id: '',
        projectId: null,
        name: texts.name,
        description: texts.description,
        status: 'DRAFT',
        held: null,
        triggerEvent: template.triggerEvent,
        triggerFilter: template.filter.length > 0 ? { logic: 'AND', conditions: template.filter } : null,
        conditions: template.forQuestions ? { typeId: questionTypeIds } : template.conditions,
        scheduleConfig: template.schedule ?? null,
        nextFireAt: null,
        actionType,
        actionConfig: config,
        asksAsUserId: null,
        agent: null,
        nextRuleId: null,
        elseRuleId: null,
        nextRuleDelayMinutes: 0,
        timeoutMinutes: null,
        priority: 0,
        consecutiveFailures: 0,
        version: 1,
        lastExecutedAt: null,
        createdByUserId: '',
        updatedByUserId: '',
        createdAt: at,
        updatedAt: at,
    });
    // Not an action the form reads back before the agent or the channel is chosen, so its words are placed here.
    if (template.asksAgent) return { ...draft, handToAgent: { agentId: '', text: texts.text } };
    return template.asksChannel ? { ...draft, notify: { ...draft.notify, words: texts.text }, channelWanted: true } : draft;
}
