/**
 * What a webhook may listen to, in the names a receiver reads (Islestone module
 * A37c; Islestone's `src/lib/webhooks/events.ts`, same licensor).
 *
 * The keys are the automation event catalogue's (A35), all of them and no
 * other, by type: a new event has to be named here. A delivery's `type` is the
 * public name beside it: a workflow state is a status in public. `webhook.test`
 * is "Send test"'s: never chosen, never an event's.
 *
 * A date trigger and a recurring rule's time (A36a) have a public name and
 * cannot be chosen: each is one rule's own, so a webhook hears it only from a
 * rule that calls it (Islestone's decisions 659 and 744). Client-safe.
 */
import { isRuleScopedAutomationEvent, type AutomationEventName, type RuleScopedAutomationEventName } from '@/lib/pm/automation/events';

export const WEBHOOK_PUBLIC_EVENT_NAMES = {
    WORK_ITEM_CREATED: 'work_item.created',
    WORK_ITEM_UPDATED: 'work_item.updated',
    WORK_ITEM_STATE_CHANGED: 'work_item.status_changed',
    WORK_ITEM_ASSIGNED: 'work_item.assigned',
    WORK_ITEM_WAITING_ON_CHANGED: 'work_item.waiting_on_changed',
    WORK_ITEM_LABELS_CHANGED: 'work_item.labels_changed',
    WORK_ITEM_FIELD_CHANGED: 'work_item.custom_field_changed',
    WORK_ITEM_CYCLE_CHANGED: 'work_item.cycle_changed',
    WORK_ITEM_MILESTONE_CHANGED: 'work_item.milestone_changed',
    WORK_ITEM_GOAL_CHANGED: 'work_item.goal_changed',
    WORK_ITEM_ESTIMATE_CHANGED: 'work_item.estimate_changed',
    WORK_ITEM_RELATION_ADDED: 'work_item.relation_added',
    WORK_ITEM_RELATION_REMOVED: 'work_item.relation_removed',
    WORK_ITEM_MOVED: 'work_item.moved',
    WORK_ITEM_DELETED: 'work_item.deleted',
    WORK_ITEM_RESTORED: 'work_item.restored',
    COMMENT_ADDED: 'comment.added',
    REVIEW_ROUND_SENT: 'review_round.sent',
    REVIEW_ROUND_COMPLETED: 'review_round.completed',
    REVIEW_ROUND_RETURNED: 'review_round.returned',
    CYCLE_COMPLETED: 'cycle.completed',
    INTAKE_REQUEST_RECEIVED: 'intake_request.received',
    INTAKE_REQUEST_DECIDED: 'intake_request.decided',
    CHECKLIST_RECORD_STARTED: 'checklist_record.started',
    CHECK_RESULT_RECORDED: 'check_result.recorded',
    CHECKLIST_SECTION_SIGNED: 'checklist_section.signed_off',
    CHECKLIST_RECORD_MOVED: 'checklist_record.moved',
    CHECKLIST_RECORD_COMPLETED: 'checklist_record.completed',
    CHECKLIST_RECORD_CANCELLED: 'checklist_record.cancelled',
    PAGE_CREATED: 'page.created',
    PAGE_RENAMED: 'page.renamed',
    PAGE_MOVED: 'page.moved',
    PAGE_DELETED: 'page.deleted',
    PAGE_RESTORED: 'page.restored',
    PAGE_EDITED: 'page.edited',
    PAGE_COMMENT_ADDED: 'page_comment.added',
    WORK_ITEM_DUE: 'work_item.due',
    CYCLE_STARTED: 'cycle.started',
    MILESTONE_DUE: 'milestone.due',
    RULE_SCHEDULE_FIRED: 'automation_rule.schedule_fired',
} as const satisfies Record<AutomationEventName, string>;

export type WebhookEventName = Exclude<AutomationEventName, RuleScopedAutomationEventName>;

/** Is it in the table at all? */
const isNamed = (name: string): name is AutomationEventName => Object.prototype.hasOwnProperty.call(WEBHOOK_PUBLIC_EVENT_NAMES, name);

/** "Send test"'s event: its public name, and the one a delivery row stores. */
export const WEBHOOK_TEST_EVENT = 'webhook.test';
export const WEBHOOK_TEST_EVENT_NAME = 'WEBHOOK_TEST';

/** The events a webhook may choose, in the catalogue's order. */
export const WEBHOOK_EVENT_NAMES: readonly WebhookEventName[] = Object.keys(WEBHOOK_PUBLIC_EVENT_NAMES).filter(isWebhookEvent);

/** The chooser's groups: the public names by the word before the dot, in the catalogue's order. */
export function webhookEventGroups(): Array<{ group: string; events: WebhookEventName[] }> {
    const groups = new Map<string, WebhookEventName[]>();
    for (const name of WEBHOOK_EVENT_NAMES) {
        const group = WEBHOOK_PUBLIC_EVENT_NAMES[name].split('.')[0]!;
        groups.set(group, [...(groups.get(group) ?? []), name]);
    }
    return [...groups].map(([group, events]) => ({ group, events }));
}

/** May a webhook listen to it? */
export function isWebhookEvent(name: string): name is WebhookEventName {
    return isNamed(name) && !isRuleScopedAutomationEvent(name);
}

/** A stored event name's public name; the name itself for one the catalogue no longer has. */
export function publicEventName(name: string): string {
    if (name === WEBHOOK_TEST_EVENT_NAME) return WEBHOOK_TEST_EVENT;
    return isNamed(name) ? WEBHOOK_PUBLIC_EVENT_NAMES[name] : name.toLowerCase();
}
