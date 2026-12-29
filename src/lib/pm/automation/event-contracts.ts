/**
 * Typed contracts of the PM module's automation events (Islestone; module
 * map, A35).
 *
 * Where `events.ts` is the STRING catalogue, this file is the SHAPE
 * catalogue: one `data` payload per event, so recording `WORK_ITEM_ASSIGNED`
 * with the wrong `data` is a type error, not a rule that silently never runs.
 *
 * Every payload holds ids, enum values, field NAMES and counts only: never a
 * title, a description, a comment's text or a field's value. The outbox and
 * the executions keep the payload, and a condition that needs a value reads
 * the item as it is now (decision 619).
 *
 * Every payload names the project the event is about (`projectId`, `null` for
 * a workspace page or a team's cycle), so a project rule hears only its
 * project's events (decision 616).
 *
 * Adapted from Islestone (`src/app-layer/automation/event-contracts.ts`),
 * same licensor.
 */
import type { CheckResultValue, WorkflowStateCategory, WorkItemPriority } from '@prisma/client';

import type { AutomationEventName } from './events';

/** What every work item's event says about where it is. */
export interface WorkItemEventBase {
    projectId: string;
    teamId: string;
    /** The item's version after the change (or at the event). */
    version: number;
}

export interface WorkItemCreatedData extends WorkItemEventBase {
    typeId: string;
    stateId: string;
    stateCategory: WorkflowStateCategory;
    priority: WorkItemPriority;
    assigneeId: string | null;
    parentId: string | null;
}

export interface WorkItemUpdatedData extends WorkItemEventBase {
    /** The field NAMES the edit changed; never their values. */
    changed: string[];
}

export interface WorkItemStateChangedData extends WorkItemEventBase {
    fromStateId: string;
    toStateId: string;
    fromCategory: WorkflowStateCategory;
    toCategory: WorkflowStateCategory;
}

export interface WorkItemAssignedData extends WorkItemEventBase {
    fromAssigneeId: string | null;
    toAssigneeId: string | null;
}

export interface WorkItemWaitingOnChangedData extends WorkItemEventBase {
    fromUserId: string | null;
    toUserId: string | null;
    /** The firm in a person's place (8.4h). */
    fromFirmId: string | null;
    toFirmId: string | null;
}

export interface WorkItemLabelsChangedData extends WorkItemEventBase {
    added: string[];
    removed: string[];
}

export interface WorkItemFieldChangedData extends WorkItemEventBase {
    /** The custom field; never its value. */
    fieldId: string;
}

export interface WorkItemCycleChangedData extends WorkItemEventBase {
    fromCycleId: string | null;
    toCycleId: string | null;
}

export interface WorkItemMilestoneChangedData extends WorkItemEventBase {
    fromMilestoneId: string | null;
    toMilestoneId: string | null;
}

export interface WorkItemGoalChangedData extends WorkItemEventBase {
    fromGoalId: string | null;
    toGoalId: string | null;
}

export interface WorkItemEstimateChangedData extends WorkItemEventBase {
    unit: 'POINTS' | 'HOURS';
}

export interface WorkItemRelationChangedData extends WorkItemEventBase {
    relationType: string;
    otherItemId: string;
}

export interface WorkItemMovedData extends WorkItemEventBase {
    fromProjectId: string;
    toProjectId: string;
}

export interface WorkItemDeletedData extends WorkItemEventBase {
    deletionId: string;
}

export interface WorkItemRestoredData extends WorkItemEventBase {
    deletionId: string;
}

/** An item comment (never its text): the comment is the entity. */
export interface CommentAddedData {
    projectId: string;
    workItemId: string;
    authorUserId: string;
}

/** A review round sent, completed or returned (A13): the round is the entity. */
export interface ReviewRoundEventData {
    projectId: string;
    workItemId: string;
    roundNumber: number;
}

/** A team's cycle closed by the rollover (A7): no project, so only a workspace rule hears it. */
export interface CycleCompletedData {
    projectId: null;
    teamId: string;
}

/**
 * An intake request arrived or was decided. Ids and codes only: never a title, text or name.
 */
export interface IntakeRequestEventData {
    projectId: string;
    channel: 'INTERNAL_FORM' | 'PUBLIC_FORM' | 'EMAIL';
    status: 'PENDING' | 'ACCEPTED' | 'DECLINED' | 'MERGED';
    formId: string | null;
    workItemId: string | null;
    declineReason: string | null;
}

/** A checklist record's events (A33): the record is the entity. Keys, numbers and values only: never a remark, a reason or a name. */
export interface ChecklistRecordEventBase {
    projectId: string;
    checklistId: string;
    /** The item the record is against, if any: the item conditions and actions apply to it. */
    workItemId: string | null;
}

export interface ChecklistRecordStartedData extends ChecklistRecordEventBase {
    versionNumber: number;
}

export interface CheckResultRecordedData extends ChecklistRecordEventBase {
    checkKey: string;
    result: CheckResultValue;
}

export interface ChecklistSectionSignedData extends ChecklistRecordEventBase {
    sectionKey: string;
    signerUserId: string;
}

export interface ChecklistRecordMovedData extends ChecklistRecordEventBase {
    fromVersionNumber: number;
    toVersionNumber: number;
}

export type ChecklistRecordClosedData = ChecklistRecordEventBase;

/** A page's events (decisions 618 and 634): the page is the entity; `projectId` null for a workspace page. */
export interface PageEventBase {
    projectId: string | null;
    kind: 'TEXT' | 'CANVAS';
}

export interface PageCreatedData extends PageEventBase {
    parentId: string | null;
}

export interface PageMovedData extends PageEventBase {
    parentId: string | null;
    fromProjectId: string | null;
}

export type PageChangedData = PageEventBase;

export interface PageEditedData extends PageEventBase {
    /** The person the edit was attributed to (decision 634). */
    editorUserId: string;
}

export interface PageCommentAddedData extends PageEventBase {
    commentId: string;
    authorUserId: string;
}

/**
 * What the date triggers share (A36a): the entity's own date, the rule's days
 * from it (negative: before), and the day the two make.
 */
export interface DateTriggerData {
    date: string;
    offsetDays: number;
    fireDay: string;
}

export interface WorkItemDueData extends WorkItemEventBase, DateTriggerData {}

/** A cycle by the day it starts: its team's, so of no project. */
export interface CycleStartedData extends DateTriggerData {
    projectId: null;
    teamId: string;
}

export interface MilestoneDueData extends DateTriggerData {
    projectId: string;
}

/** A recurring rule's own time, about no item (decision 633). */
export interface RuleScheduleFiredData {
    projectId: string | null;
    /** The time it was to fire at (ISO), not the one it did. */
    scheduledFor: string;
}

/** Every event's payload, by name. */
export interface AutomationEventDataMap {
    WORK_ITEM_CREATED: WorkItemCreatedData;
    WORK_ITEM_UPDATED: WorkItemUpdatedData;
    WORK_ITEM_STATE_CHANGED: WorkItemStateChangedData;
    WORK_ITEM_ASSIGNED: WorkItemAssignedData;
    WORK_ITEM_WAITING_ON_CHANGED: WorkItemWaitingOnChangedData;
    WORK_ITEM_LABELS_CHANGED: WorkItemLabelsChangedData;
    WORK_ITEM_FIELD_CHANGED: WorkItemFieldChangedData;
    WORK_ITEM_CYCLE_CHANGED: WorkItemCycleChangedData;
    WORK_ITEM_MILESTONE_CHANGED: WorkItemMilestoneChangedData;
    WORK_ITEM_GOAL_CHANGED: WorkItemGoalChangedData;
    WORK_ITEM_ESTIMATE_CHANGED: WorkItemEstimateChangedData;
    WORK_ITEM_RELATION_ADDED: WorkItemRelationChangedData;
    WORK_ITEM_RELATION_REMOVED: WorkItemRelationChangedData;
    WORK_ITEM_MOVED: WorkItemMovedData;
    WORK_ITEM_DELETED: WorkItemDeletedData;
    WORK_ITEM_RESTORED: WorkItemRestoredData;
    COMMENT_ADDED: CommentAddedData;
    REVIEW_ROUND_SENT: ReviewRoundEventData;
    REVIEW_ROUND_COMPLETED: ReviewRoundEventData;
    REVIEW_ROUND_RETURNED: ReviewRoundEventData;
    CYCLE_COMPLETED: CycleCompletedData;
    INTAKE_REQUEST_RECEIVED: IntakeRequestEventData;
    INTAKE_REQUEST_DECIDED: IntakeRequestEventData;
    CHECKLIST_RECORD_STARTED: ChecklistRecordStartedData;
    CHECK_RESULT_RECORDED: CheckResultRecordedData;
    CHECKLIST_SECTION_SIGNED: ChecklistSectionSignedData;
    CHECKLIST_RECORD_MOVED: ChecklistRecordMovedData;
    CHECKLIST_RECORD_COMPLETED: ChecklistRecordClosedData;
    CHECKLIST_RECORD_CANCELLED: ChecklistRecordClosedData;
    PAGE_CREATED: PageCreatedData;
    PAGE_RENAMED: PageChangedData;
    PAGE_MOVED: PageMovedData;
    PAGE_DELETED: PageChangedData;
    PAGE_RESTORED: PageChangedData;
    PAGE_EDITED: PageEditedData;
    PAGE_COMMENT_ADDED: PageCommentAddedData;
    WORK_ITEM_DUE: WorkItemDueData;
    CYCLE_STARTED: CycleStartedData;
    MILESTONE_DUE: MilestoneDueData;
    RULE_SCHEDULE_FIRED: RuleScheduleFiredData;
}

// Compile-time assertion: the shape catalogue names exactly the string
// catalogue. A new catalogue entry without a contract, or a contract without
// an entry, is a TypeScript error here.
type _MissingContract = Exclude<AutomationEventName, keyof AutomationEventDataMap>;
type _MissingEntry = Exclude<keyof AutomationEventDataMap, AutomationEventName>;
const _catalogueCheck: [_MissingContract, _MissingEntry] extends [never, never] ? true : false = true;

/**
 * The cascade an event belongs to (decision 621): stamped by the recorder from
 * the context when a rule's execution makes the change, absent otherwise.
 */
export interface AutomationChainMark {
    rootExecutionId: string;
    sourceExecutionId: string;
    /** The depth the executions this event starts run at. */
    depth: number;
}

/**
 * What a usecase hands to the recorder: the event less what the recorder
 * stamps (the workspace, the actor and its kind, the time, the cascade), so
 * an event cannot be forged into another workspace or another person's name.
 */
export type AutomationEventInput = {
    [E in AutomationEventName]: {
        event: E;
        entityId: string;
        /** The rule's idempotency key with its id: a version, an id, a day. */
        stableKey: string;
        data: AutomationEventDataMap[E];
    };
}[AutomationEventName];

/** The events whose data extends `WorkItemEventBase`. */
export type WorkItemEventName = {
    [E in keyof AutomationEventDataMap]: AutomationEventDataMap[E] extends WorkItemEventBase ? E : never;
}[keyof AutomationEventDataMap];

/** The events whose data extends `ChecklistRecordEventBase`. */
export type ChecklistRecordEventName = {
    [E in keyof AutomationEventDataMap]: AutomationEventDataMap[E] extends ChecklistRecordEventBase ? E : never;
}[keyof AutomationEventDataMap];

/** The events whose data extends `PageEventBase`. */
export type PageEventName = {
    [E in keyof AutomationEventDataMap]: AutomationEventDataMap[E] extends PageEventBase ? E : never;
}[keyof AutomationEventDataMap];
