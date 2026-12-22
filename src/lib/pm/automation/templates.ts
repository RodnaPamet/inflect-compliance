/**
 * The template library (Islestone module A35e; Islestone's
 * `lib/automation/templates.ts`, sub-phase 5.1b, same licensor, without its two
 * chat channel templates): rules a person starts from. A template fills the
 * builder; the person completes it and saves it as a draft or on, so choosing
 * one creates nothing. Each names only an emitted trigger and recipients by
 * role, so it needs no id a workspace may lack; a unit test parses every
 * template's action, in both languages, against the server's schemas.
 */
import type { AutomationActionConfig, NotifyRole } from './action-config';
import type { AutomationEventName } from './events';
import type { FilterCondition } from './filters';
import { draftFromRule, type RuleDraft } from './rule-draft';

export const AUTOMATION_TEMPLATE_CATEGORIES = ['notices', 'assignment', 'reviews', 'checklists'] as const;
export type AutomationTemplateCategory = (typeof AUTOMATION_TEMPLATE_CATEGORIES)[number];

export type AutomationTemplateId = 'commentToAssignee' | 'cancelledToWatchers' | 'urgentToAssignee' | 'unassignedToCreator' | 'reviewReturnedComment' | 'failedCheckComment';

export interface AutomationTemplate {
    id: AutomationTemplateId;
    category: AutomationTemplateCategory;
    triggerEvent: AutomationEventName;
    filter: readonly FilterCondition[];
    conditions: Readonly<Record<string, readonly string[]>> | null;
    /** The action, its words or comment being the template's own message, already in the reader's language. */
    action: (text: string) => AutomationActionConfig;
}

const tell = (roles: NotifyRole[]) => (words: string): AutomationActionConfig => ({ actionType: 'NOTIFY', config: { words, userIds: [], recipientListIds: [], roles } });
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
    {
        id: 'unassignedToCreator',
        category: 'assignment',
        triggerEvent: 'WORK_ITEM_CREATED',
        filter: [],
        conditions: { assigneeId: ['none'] },
        action: () => ({ actionType: 'ASSIGN', config: { assignee: { kind: 'creator' } } }),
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

/** The builder's draft a template starts: a draft, the workspace's, with the template's words. */
export function draftFromTemplate(template: AutomationTemplate, texts: { name: string; description: string; text: string }): RuleDraft {
    const { actionType, config } = template.action(texts.text);
    const at = new Date(0).toISOString();
    return draftFromRule({
        id: '',
        projectId: null,
        name: texts.name,
        description: texts.description,
        status: 'DRAFT',
        held: null,
        triggerEvent: template.triggerEvent,
        triggerFilter: template.filter.length > 0 ? { logic: 'AND', conditions: template.filter } : null,
        conditions: template.conditions,
        scheduleConfig: null,
        nextFireAt: null,
        actionType,
        actionConfig: config,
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
}
