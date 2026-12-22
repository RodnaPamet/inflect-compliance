/**
 * The PM module's automation event catalogue (Islestone; module map, A35;
 * Islestone's owner decisions 612, 618 and 634).
 *
 * The STRING catalogue: every event a rule may wait for, the entity it names
 * and where its work item is, if it has one. `event-contracts.ts` is the
 * SHAPE catalogue (one data payload per event); a compile-time check there
 * holds the two equal, and `tests/guards/pm-automation-events.test.ts` holds
 * this list to the places that record one, in both directions: every name
 * here is recorded somewhere, no reserved name is, and every audited change
 * that has an event records it.
 *
 * Import-free: client code (the builder and its labels, A36) reads it.
 *
 * Adapted from Islestone (`src/app-layer/automation/events.ts`), same
 * licensor.
 */

/**
 * Where an event's work item is, for the item conditions and the item
 * actions (decision 618): the event's own entity (`entity`), the item a
 * comment, a review round or a checklist record is on (`workItemId` in
 * `data`; a record may be on none), or none.
 */
export type AutomationEventItemSource = 'entity' | 'workItemId' | 'none';

export interface AutomationEventSpec {
    /** The `entityType` the event names. */
    entityType: 'WorkItem' | 'Comment' | 'WorkItemReviewRound' | 'Cycle' | 'Milestone' | 'IntakeRequest' | 'ChecklistRecord' | 'Page' | 'PmAutomationRule';
    item: AutomationEventItemSource;
}

export const AUTOMATION_EVENTS = {
    WORK_ITEM_CREATED: { entityType: 'WorkItem', item: 'entity' },
    WORK_ITEM_UPDATED: { entityType: 'WorkItem', item: 'entity' },
    WORK_ITEM_STATE_CHANGED: { entityType: 'WorkItem', item: 'entity' },
    WORK_ITEM_ASSIGNED: { entityType: 'WorkItem', item: 'entity' },
    WORK_ITEM_WAITING_ON_CHANGED: { entityType: 'WorkItem', item: 'entity' },
    WORK_ITEM_LABELS_CHANGED: { entityType: 'WorkItem', item: 'entity' },
    WORK_ITEM_FIELD_CHANGED: { entityType: 'WorkItem', item: 'entity' },
    WORK_ITEM_CYCLE_CHANGED: { entityType: 'WorkItem', item: 'entity' },
    WORK_ITEM_MILESTONE_CHANGED: { entityType: 'WorkItem', item: 'entity' },
    WORK_ITEM_GOAL_CHANGED: { entityType: 'WorkItem', item: 'entity' },
    WORK_ITEM_ESTIMATE_CHANGED: { entityType: 'WorkItem', item: 'entity' },
    WORK_ITEM_RELATION_ADDED: { entityType: 'WorkItem', item: 'entity' },
    WORK_ITEM_RELATION_REMOVED: { entityType: 'WorkItem', item: 'entity' },
    WORK_ITEM_MOVED: { entityType: 'WorkItem', item: 'entity' },
    WORK_ITEM_DELETED: { entityType: 'WorkItem', item: 'entity' },
    WORK_ITEM_RESTORED: { entityType: 'WorkItem', item: 'entity' },
    COMMENT_ADDED: { entityType: 'Comment', item: 'workItemId' },
    REVIEW_ROUND_SENT: { entityType: 'WorkItemReviewRound', item: 'workItemId' },
    REVIEW_ROUND_COMPLETED: { entityType: 'WorkItemReviewRound', item: 'workItemId' },
    REVIEW_ROUND_RETURNED: { entityType: 'WorkItemReviewRound', item: 'workItemId' },
    CYCLE_COMPLETED: { entityType: 'Cycle', item: 'none' },
    INTAKE_REQUEST_RECEIVED: { entityType: 'IntakeRequest', item: 'none' },
    INTAKE_REQUEST_DECIDED: { entityType: 'IntakeRequest', item: 'none' },
    CHECKLIST_RECORD_STARTED: { entityType: 'ChecklistRecord', item: 'workItemId' },
    CHECK_RESULT_RECORDED: { entityType: 'ChecklistRecord', item: 'workItemId' },
    CHECKLIST_SECTION_SIGNED: { entityType: 'ChecklistRecord', item: 'workItemId' },
    CHECKLIST_RECORD_MOVED: { entityType: 'ChecklistRecord', item: 'workItemId' },
    CHECKLIST_RECORD_COMPLETED: { entityType: 'ChecklistRecord', item: 'workItemId' },
    CHECKLIST_RECORD_CANCELLED: { entityType: 'ChecklistRecord', item: 'workItemId' },
    PAGE_CREATED: { entityType: 'Page', item: 'none' },
    PAGE_RENAMED: { entityType: 'Page', item: 'none' },
    PAGE_MOVED: { entityType: 'Page', item: 'none' },
    PAGE_DELETED: { entityType: 'Page', item: 'none' },
    PAGE_RESTORED: { entityType: 'Page', item: 'none' },
    PAGE_EDITED: { entityType: 'Page', item: 'none' },
    PAGE_COMMENT_ADDED: { entityType: 'Page', item: 'none' },
    // A36a (decision 620): not a change but a rule's own date or schedule, each
    // recorded for that rule alone (`RULE_SCOPED_AUTOMATION_EVENTS`).
    WORK_ITEM_DUE: { entityType: 'WorkItem', item: 'entity' },
    CYCLE_STARTED: { entityType: 'Cycle', item: 'none' },
    MILESTONE_DUE: { entityType: 'Milestone', item: 'none' },
    RULE_SCHEDULE_FIRED: { entityType: 'PmAutomationRule', item: 'none' },
} as const satisfies Record<string, AutomationEventSpec>;

export type AutomationEventName = keyof typeof AUTOMATION_EVENTS;

export const AUTOMATION_EVENT_NAMES = Object.keys(AUTOMATION_EVENTS) as AutomationEventName[];

/**
 * Names a later area of the module map records: in the vocabulary, never
 * accepted as a rule's trigger until then (`isKnownAutomationEvent` refuses
 * them). Source control (Islestone's 5.3) has no area yet.
 */
export const RESERVED_AUTOMATION_EVENTS: Readonly<Record<string, 'later'>> = {
    PULL_REQUEST_OPENED: 'later',
    PULL_REQUEST_MERGED: 'later',
    BRANCH_LINKED: 'later',
};

export function isKnownAutomationEvent(name: string): name is AutomationEventName {
    return Object.prototype.hasOwnProperty.call(AUTOMATION_EVENTS, name);
}

export function isReservedAutomationEvent(name: string): boolean {
    return Object.prototype.hasOwnProperty.call(RESERVED_AUTOMATION_EVENTS, name);
}

/**
 * The events recorded for ONE rule (A36a, decision 620): a date trigger comes so
 * many days from a date, and a recurring rule at its own times, so what one rule
 * hears is nothing to another. No webhook listens to them
 * (`src/lib/pm/webhooks/events.ts`); one hears of them by a rule that calls it.
 */
export const RULE_SCOPED_AUTOMATION_EVENTS = ['WORK_ITEM_DUE', 'CYCLE_STARTED', 'MILESTONE_DUE', 'RULE_SCHEDULE_FIRED'] as const satisfies readonly AutomationEventName[];
export type RuleScopedAutomationEventName = (typeof RULE_SCOPED_AUTOMATION_EVENTS)[number];

export const isRuleScopedAutomationEvent = (name: string): name is RuleScopedAutomationEventName => (RULE_SCOPED_AUTOMATION_EVENTS as readonly string[]).includes(name);

/** Does a rule on this event have a work item to test and act on (decision 618)? */
export function eventHasItem(name: AutomationEventName): boolean {
    return AUTOMATION_EVENTS[name].item !== 'none';
}
