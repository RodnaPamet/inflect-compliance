/**
 * The fields each event's payload carries, which a trigger filter may name
 * (Islestone; module map, A35): an unknown key is refused at save, never
 * ignored at run time.
 *
 * Import-free and client-safe, as `events.ts`. A unit test holds every list
 * equal to the keys of its contract's example payload.
 *
 * Adapted from Islestone (`src/app-layer/automation/event-fields.ts`), same
 * licensor.
 */
import type { AutomationEventName } from './events';

const WORK_ITEM = ['projectId', 'teamId', 'version'] as const;
const PAGE = ['projectId', 'kind'] as const;
const INTAKE = ['projectId', 'channel', 'status', 'formId', 'workItemId', 'declineReason'] as const;
const CHECKLIST = ['projectId', 'checklistId', 'workItemId'] as const;
const REVIEW = ['projectId', 'workItemId', 'roundNumber'] as const;
const DATE_TRIGGER = ['date', 'offsetDays', 'fireDay'] as const;

export const AUTOMATION_EVENT_FIELDS: Readonly<Record<AutomationEventName, readonly string[]>> = {
    WORK_ITEM_CREATED: [...WORK_ITEM, 'typeId', 'stateId', 'stateCategory', 'priority', 'assigneeId', 'parentId'],
    WORK_ITEM_UPDATED: [...WORK_ITEM, 'changed'],
    WORK_ITEM_STATE_CHANGED: [...WORK_ITEM, 'fromStateId', 'toStateId', 'fromCategory', 'toCategory'],
    WORK_ITEM_ASSIGNED: [...WORK_ITEM, 'fromAssigneeId', 'toAssigneeId'],
    WORK_ITEM_WAITING_ON_CHANGED: [...WORK_ITEM, 'fromUserId', 'toUserId', 'fromFirmId', 'toFirmId'],
    WORK_ITEM_LABELS_CHANGED: [...WORK_ITEM, 'added', 'removed'],
    WORK_ITEM_FIELD_CHANGED: [...WORK_ITEM, 'fieldId'],
    WORK_ITEM_CYCLE_CHANGED: [...WORK_ITEM, 'fromCycleId', 'toCycleId'],
    WORK_ITEM_MILESTONE_CHANGED: [...WORK_ITEM, 'fromMilestoneId', 'toMilestoneId'],
    WORK_ITEM_GOAL_CHANGED: [...WORK_ITEM, 'fromGoalId', 'toGoalId'],
    WORK_ITEM_ESTIMATE_CHANGED: [...WORK_ITEM, 'unit'],
    WORK_ITEM_RELATION_ADDED: [...WORK_ITEM, 'relationType', 'otherItemId'],
    WORK_ITEM_RELATION_REMOVED: [...WORK_ITEM, 'relationType', 'otherItemId'],
    WORK_ITEM_MOVED: [...WORK_ITEM, 'fromProjectId', 'toProjectId'],
    WORK_ITEM_DELETED: [...WORK_ITEM, 'deletionId'],
    WORK_ITEM_RESTORED: [...WORK_ITEM, 'deletionId'],
    COMMENT_ADDED: ['projectId', 'workItemId', 'authorUserId'],
    REVIEW_ROUND_SENT: REVIEW,
    REVIEW_ROUND_COMPLETED: REVIEW,
    REVIEW_ROUND_RETURNED: REVIEW,
    CYCLE_COMPLETED: ['projectId', 'teamId'],
    INTAKE_REQUEST_RECEIVED: INTAKE,
    INTAKE_REQUEST_DECIDED: INTAKE,
    CHECKLIST_RECORD_STARTED: [...CHECKLIST, 'versionNumber'],
    CHECK_RESULT_RECORDED: [...CHECKLIST, 'checkKey', 'result'],
    CHECKLIST_SECTION_SIGNED: [...CHECKLIST, 'sectionKey', 'signerUserId'],
    CHECKLIST_RECORD_MOVED: [...CHECKLIST, 'fromVersionNumber', 'toVersionNumber'],
    CHECKLIST_RECORD_COMPLETED: CHECKLIST,
    CHECKLIST_RECORD_CANCELLED: CHECKLIST,
    PAGE_CREATED: [...PAGE, 'parentId'],
    PAGE_RENAMED: PAGE,
    PAGE_MOVED: [...PAGE, 'parentId', 'fromProjectId'],
    PAGE_DELETED: PAGE,
    PAGE_RESTORED: PAGE,
    PAGE_EDITED: [...PAGE, 'editorUserId'],
    PAGE_COMMENT_ADDED: [...PAGE, 'commentId', 'authorUserId'],
    WORK_ITEM_DUE: [...WORK_ITEM, ...DATE_TRIGGER],
    CYCLE_STARTED: ['projectId', 'teamId', ...DATE_TRIGGER],
    MILESTONE_DUE: ['projectId', ...DATE_TRIGGER],
    RULE_SCHEDULE_FIRED: ['projectId', 'scheduledFor'],
};
