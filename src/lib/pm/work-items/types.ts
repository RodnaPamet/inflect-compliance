/**
 * The shapes the PM module's work-item views read from its API (Islestone
 * module A3; Islestone's `src/lib/work-items/types.ts`, same licensor). Client-safe on purpose: the list, the board and the
 * detail import these, and so does the server usecase that builds the view
 * configuration, so the two cannot drift. The row mirrors `toWorkItemDto`
 * (`src/app-layer/usecases/pm/work-item-shared.ts`) after JSON: dates are
 * strings, due and start dates `YYYY-MM-DD` (date-only, never shifted by a
 * time zone).
 */
import type { WorkflowStateCategory, WorkItemPriority } from '@prisma/client';

import type { ReviewOutcomeValue, ReviewRoundStatusValue, ReviewStepModeValue, ReviewSummary } from '@/app-layer/domain/pm/review-steps';
import type { DraftedAnswer } from '@/lib/pm/answer/types';
import type { AskedAgent, DelegateGlance, WritingAgent } from '@/lib/pm/delegate/types';
import type { FirmChoice } from '@/lib/pm/firms/firm';
import type { AttachmentData } from '@/lib/pm/files/attachments';
import type { ViewGoal, ViewInitiative } from '@/lib/pm/goals/types';
import type { ItemTextDocument } from '@/lib/pm/item-text';
import type { CustomFieldType, CustomFieldValueData } from '@/lib/pm/work-items/custom-fields';
import type { EstimateUnitValue } from '@/lib/pm/work-items/estimate';
import type { FieldSetEntry } from '@/lib/pm/work-items/field-sets';
import type { PmSavedViewConfig } from '@/lib/pm/work-items/saved-view';

export type { ReviewOutcomeValue, ReviewRoundStatusValue, ReviewStepModeValue, ReviewSummary, WorkflowStateCategory, WorkItemPriority };

/** The categories in their life-cycle order (ADR 0002 §3 of Islestone). */
export const WORKFLOW_STATE_CATEGORIES: readonly WorkflowStateCategory[] = ['BACKLOG', 'UNSTARTED', 'STARTED', 'DONE', 'CANCELLED'];

/** The most pressing first, as the views list them. */
export const PRIORITY_ORDER: readonly WorkItemPriority[] = ['URGENT', 'HIGH', 'MEDIUM', 'LOW', 'NONE'];

/** One work item as the list, the board and the sub-items table read it. */
export interface WorkItemRow {
    id: string;
    key: string;
    number: number;
    title: string;
    projectId: string;
    teamId: string;
    typeId: string;
    stateId: string;
    stateCategory: WorkflowStateCategory;
    priority: WorkItemPriority;
    assigneeId: string | null;
    createdByUserId: string;
    parentId: string | null;
    /** The cycle the item is planned in (A6c), a cycle of its own team, or none. */
    cycleId: string | null;
    /** The milestone the item is aimed at (A7b), one of its own project's, or none. */
    milestoneId: string | null;
    /** The goal the item names itself (A16b), or none; absent on a row built before A16b. */
    goalId?: string | null;
    /** The member an open item waits on (A10a), or nobody; absent on a row built before A10a. */
    waitingOnUserId?: string | null;
    /** The firm it waits on in a person's place (8.4h), with its name; absent on a row built before 8.4h. */
    waitingOnFirm?: { id: string; name: string } | null;
    /** The comment marked as the item's answer (A10c), or none; absent on a row built before A10c. */
    answerCommentId?: string | null;
    /** The repeat this item is an occurrence of (A7d), or none; absent on a row built before A7d. */
    recurrenceId?: string | null;
    /** The occurrence's date, when the item is one (A7d). */
    occurrenceOn?: string | null;
    /** The item has a repeat set on it (A7d). */
    repeats?: boolean;
    /**
     * The estimate's two columns (A19a): only the one of the item's team's
     * current unit is shown and counted (`countedEstimate` in `estimate.ts`,
     * with `config.teams`); the other is kept. Absent on a row built before A19a.
     */
    estimatePoints?: number | null;
    estimateMinutes?: number | null;
    /** Where the item's review stands (A13d, `reviewSummaryOf`): the list's column and the card's mark; absent on a row built before A13d. */
    review?: ReviewSummary | null;
    /** The agent the item is handed to and where its live session stands (6.3b), or none; absent where the read carries none (a write's refusal, the sub-items). */
    delegate?: DelegateGlance | null;
    sortKey: string;
    startDate: string | null;
    dueDate: string | null;
    version: number;
    labelIds: string[];
    /** The custom-field values by field id (A5b): on the detail and a one-project list's rows; absent where the read carries none. */
    customFields?: Record<string, CustomFieldValueData>;
    /** How many files of its own the item holds (A31b): on a list's rows while files are open; absent on a write's answer. */
    attachmentCount?: number;
    createdAt: string;
    updatedAt: string;
}

/** A page of the cursor list. */
export interface WorkItemPage {
    items: WorkItemRow[];
    pageInfo: { nextCursor?: string; hasNextPage: boolean };
    /** With `q` (A11a): more descriptions and comments matched than are searched, so only the most recent ones count. */
    contentMatchesBounded?: boolean;
}

/** The detail read (`GET /pm/work-items/:id`). */
export interface WorkItemDetailData extends WorkItemRow {
    /** The description as an item-text document, or `null` for none. */
    description: ItemTextDocument | null;
    /** Whom the description mentions (A12d): only they are shown as people. */
    descriptionMentions?: string[];
    /** The agent that made the item by itself for whoever `createdByUserId` names (6.3e); absent on an item read before H7. */
    byAgent?: WritingAgent | null;
    project: { id?: string; keyPrefix: string; name?: string; archivedAt?: string | null };
    state: { id: string; name: string; category: WorkflowStateCategory; archivedAt?: string | null };
    type: { id: string; name: string } | null;
    parent: { id: string; key: string; title: string } | null;
    labels: Array<{ id: string; name: string; color: string | null }>;
    counts: { subItems: number; comments: number; watchers: number };
    /** An import made the item or brought history onto it (#6904), so its imported changes are asked for; absent on an item read before #6904. */
    imported?: boolean;
    /** The marked answer's comment (A10c), pinned on the detail; absent on an item read before A10c. */
    answer?: { id: string; authorUserId: string; body: ItemTextDocument | null; mentions?: string[]; askedAgent?: AskedAgent | null; byAgent?: WritingAgent | null; drafted?: DraftedAnswer | null; editedAt: string | null; createdAt: string } | null;
}

/** `GET /pm/work-items/by-key/<key>`: the item sits under `item`, beside the key it has now. */
export interface WorkItemByKey {
    item: WorkItemRow;
    canonicalKey: string;
    /** The asked key is an old one: a retired prefix, or a moved item's. */
    redirected: boolean;
}

export interface ViewProject {
    id: string;
    teamId: string;
    name: string;
    keyPrefix: string;
    archived: boolean;
    /** The project's deadline, `YYYY-MM-DD` (A14b). */
    dueDate?: string | null;
    /** It was made as the workspace's sample (8.2); absent on every other project. */
    sample?: true;
    /** Only its people and the Owners see it (8.4d); absent on a project everybody sees. */
    isPrivate?: true;
    /** What a guest may do in it, by their level there (8.4g); absent for everybody else, whose keys are the same in every project. */
    offers?: WorkItemAffordances;
}

export interface ViewState {
    id: string;
    teamId: string;
    name: string;
    category: WorkflowStateCategory;
    isDefault: boolean;
}

export interface ViewType {
    id: string;
    name: string;
    icon: string | null;
    color: string | null;
}

export interface ViewLabel {
    id: string;
    teamId: string | null;
    name: string;
    color: string | null;
}

export interface ViewCustomFieldOption {
    id: string;
    name: string;
    color: string | null;
    archived: boolean;
}

/** A project's custom field as the views render it (A5c). */
export interface ViewCustomField {
    id: string;
    projectId: string;
    name: string;
    type: CustomFieldType;
    archived: boolean;
    /** In option order, archived ones included (they stay on the items that hold them). */
    options: ViewCustomFieldOption[];
}

/** What every work-item view renders with: small sets, read once on the server. */
export interface WorkItemViewConfig {
    projects: ViewProject[];
    /** Each team with its estimate unit (A19a; `null`: the team does not estimate). */
    teams: Array<{ id: string; name: string; estimateUnit?: EstimateUnitValue | null }>;
    /** Every team's live states, in each team's workflow order. */
    states: ViewState[];
    types: ViewType[];
    labels: ViewLabel[];
    /** The page's project's live custom fields (A5c); none on a page across projects. */
    customFields: ViewCustomField[];
    /** Every team's cycles (A6c), newest first; none for a reader without `pm_cycles.view`. */
    cycles: ViewCycle[];
    /** The visible projects' milestones (A7b), each project's in its order; none for a reader without `pm_projects.view`. */
    milestones: ViewMilestone[];
    /** Live, unarchived goals and initiatives (A16c): the Goal picker and the two filters; absent or empty without `pm_goals.view`. */
    goals?: ViewGoal[];
    initiatives?: ViewInitiative[];
    /** The workspace's firms by name, the retired ones last (8.4h): offered in "Waiting on", its filter and its lanes. Absent for a guest, who is told of none but those they meet. */
    firms?: FirmChoice[];
    /** Every type's built-in field rules, and the page's project's custom-field rules (A10b, `field-sets.ts`). */
    fieldSetEntries: FieldSetEntry[];
}

/**
 * Why somebody is named and chosen for nothing new (8.1d): they have no seat in the
 * module, or their membership is deactivated. `NOT_SAID` is a guest's answer: which of
 * the two it is concerns the workspace alone.
 */
export type MemberAway = 'NO_SEAT' | 'DEACTIVATED' | 'NOT_SAID';

/** A member a picker offers, or, where `away` is set, one who is only named (`GET /pm/members`). */
export interface Member {
    id: string;
    name: string | null;
    email: string;
    image: string | null;
    /** The name of the firm they are from (8.4h); absent for whoever is from none. */
    firm?: string;
    away?: MemberAway;
}

/** What the page offers, asked on the server (`workItemAffordances`); never a role in a component. */
export interface WorkItemAffordances {
    create: boolean;
    edit: boolean;
    assign: boolean;
    comment: boolean;
    delete: boolean;
    /** Define the project's custom fields (`pm_projects.edit`, A5c). */
    manageCustomFields: boolean;
    /** Name or clear an item's goal in a picker (`pm_work_items.edit` and `pm_goals.view`, A16c). */
    nameGoals?: boolean;
    /** An item's time (A19d): see everyone's (`pm_time.view`), see and record one's own (`pm_time.track`). Absent: neither. */
    time?: { view: boolean; track: boolean };
    /** The deployment opened attachments (`PM_FILES`, A31c). Absent: no view asks for a file or shows where one would be. */
    files?: boolean;
    /** The deployment opened search by meaning (`PM_KNOWLEDGE`, 6.5c). Absent: no view asks what is related to an item. */
    related?: boolean;
}

/** A cycle's status, derived from its dates and the rollover (A6a). */
export type CycleStatusName = 'upcoming' | 'current' | 'ended' | 'completed';

/** A cycle as the views name it (pickers, filters, lanes and the column; A6). */
export interface ViewCycle {
    id: string;
    teamId: string;
    number: number;
    name: string | null;
    /** `YYYY-MM-DD`, inclusive. */
    startsOn: string;
    endsOn: string;
    status: CycleStatusName;
}

/** A cycle's live, visible items not cancelled: in scope, started (or done), done. */
export interface CycleCounts {
    scope: number;
    started: number;
    completed: number;
}

/** A cycle as `GET /pm/cycles` and `GET /pm/cycles/:id` return it (A6a). */
export interface CycleData extends ViewCycle {
    fromSchedule: boolean;
    completedAt: string | null;
    daysLeft: number;
    counts: CycleCounts;
}

/** What a cycle page offers this viewer (`cycleAffordances`, asked on the server, A6c). */
export interface CycleAffordances {
    manageCycles: boolean;
    planItems: boolean;
}

/** A milestone as the views name it (pickers, filters, lanes and the column; A7). */
export interface ViewMilestone {
    id: string;
    projectId: string;
    name: string;
    /** `YYYY-MM-DD`, or none. */
    dueDate: string | null;
}

/** A milestone's live, visible items not cancelled (`scope`) and the done ones (A7a). */
export interface MilestoneProgress {
    scope: number;
    done: number;
}

/** A milestone as `GET /pm/projects/:id/milestones` returns it (A7a): progress and "late" derived on the read. */
export interface MilestoneData extends ViewMilestone {
    progress: MilestoneProgress;
    late: boolean;
}

/** What a milestone page offers this viewer (`milestoneAffordances`, asked on the server). */
export interface MilestoneAffordances {
    manageMilestones: boolean;
    planItems: boolean;
}

/** An item template as `GET /pm/projects/:id/item-templates` returns it (A7c1). */
export interface WorkItemTemplateData {
    id: string;
    projectId: string;
    name: string;
    title: string;
    /** The document while it is current, else the stored text converted. */
    description: ItemTextDocument | null;
    typeId: string | null;
    priority: WorkItemPriority;
    labelIds: string[];
    assigneeId: string | null;
    dueInDays: number | null;
    /** The new item's estimate (A19a), in the unit its project's team used when it was saved. */
    estimatePoints?: number | null;
    estimateMinutes?: number | null;
    /** Field id → the value as a create takes it. */
    customFields: Record<string, unknown>;
    subItems: Array<{ title: string }>;
    archived: boolean;
}

/** What a templates manager offers this viewer (`templateAffordances`, asked on the server). */
export interface TemplateAffordances {
    manageItemTemplates: boolean;
    useProjectTemplates: boolean;
    manageProjectTemplates: boolean;
}

/** One day of a cycle's burn-up (A6b): items in scope, started (or done) and done at the day's end. */
export interface BurnUpPointData {
    date: string;
    scope: number;
    started: number;
    completed: number;
    /** In-scope items with no estimate in the counted unit (A19a); absent for the items measure. */
    unestimated?: number;
}

/** What a burn-up counts (A19a): items always; points or hours when the cycle's team estimates in them. */
export type BurnUpMeasureName = 'items' | 'points' | 'hours';

/** `GET /pm/cycles/:id/burn-up`: no points before the cycle starts; `truncated` past the item cap. */
export interface BurnUpData {
    points: BurnUpPointData[];
    truncated: boolean;
    /** What the points count; hours as minutes. */
    measure: BurnUpMeasureName;
    /** The measures this cycle offers: `items`, and its team's estimate unit's. */
    measures: BurnUpMeasureName[];
}

/** A team's cycle settings (`GET /pm/teams/:id/cycle-schedule`); `saved` false: never saved, the defaults. */
export interface CycleScheduleData {
    teamId: string;
    saved: boolean;
    enabled: boolean;
    lengthWeeks: number;
    firstStartsOn: string;
    upcomingCount: number;
    rollover: 'NEXT_CYCLE' | 'NO_CYCLE';
}

/**
 * What the views menu offers this viewer (`savedViewAffordances`, asked on
 * the server, A5c4); `null` on a page for a reader without `pm_views.view`.
 */
export interface SavedViewAffordances {
    savePersonal: boolean;
    saveShared: boolean;
    /** A module Admin deletes someone else's shared view. */
    moderate: boolean;
}

/** One saved view as the API answers it (`toSavedViewDto`, A5a). */
export interface SavedViewData {
    id: string;
    name: string;
    visibility: 'PERSONAL' | 'SHARED';
    projectId: string | null;
    project: { keyPrefix: string; name: string; isPrivate?: boolean } | null;
    layout: 'LIST' | 'BOARD' | 'TIMELINE' | 'CALENDAR';
    config: PmSavedViewConfig;
    createdByUserId: string;
    mine: boolean;
    createdAt: string;
    updatedAt: string;
}

/** One comment (`GET /pm/work-items/:id/comments`), with what the reader may do with it. */
export interface CommentRow {
    id: string;
    workItemId: string;
    authorUserId: string;
    /** The comment's text as an item-text document. */
    body: ItemTextDocument | null;
    /** Whom it mentions (A12d): only they are shown as people. */
    mentions?: string[];
    /** The agent it asked (6.3d): only it is shown as one. */
    askedAgent?: AskedAgent | null;
    /** The agent that wrote it by itself, as its author (6.3e). */
    byAgent?: WritingAgent | null;
    /** Set on an answer an agent drafted and its author approved (7.8a). */
    drafted?: DraftedAnswer | null;
    /** Its files (A31b); empty while files are closed. */
    attachments?: AttachmentData[];
    editedAt: string | null;
    createdAt: string;
    /** What the reader may do with it, the marked answer (A10c) being locked; asked on the server. */
    affordances?: { edit: boolean; delete: boolean; markAnswer: boolean; isAnswer: boolean };
}

export interface CommentsPage {
    items: CommentRow[];
    pageInfo: { nextCursor?: string; hasNextPage: boolean };
}

export interface WatcherRow {
    userId: string;
    createdAt: string;
}

export type WorkItemRelationType = 'BLOCKS' | 'RELATES' | 'DUPLICATES';

/** A relation's other end: a reader who may not see it gets its id alone. */
export type RelationEnd = { id: string; hidden: true } | { id: string; hidden: false; key: string; title: string; stateCategory: WorkflowStateCategory };

export interface RelationRow {
    id: string;
    type: WorkItemRelationType;
    createdAt: string;
    item: RelationEnd;
}

export interface RelationsData {
    outgoing: RelationRow[];
    incoming: RelationRow[];
}

export interface LinkRow {
    id: string;
    /** `PAGE`: `location` is the page's id, `title` its current title, null with `access: 'none'` for a page the reader may not see (A26a). */
    type: 'URL' | 'PULL_REQUEST' | 'COMMIT' | 'PAGE';
    location: string;
    title: string | null;
    /** On a `PAGE` link only. */
    access?: 'read' | 'none';
    createdByUserId: string;
    createdAt: string;
}

/** The rule behind an Activity entry (A35e): `linkable` for a reader of rules, `name` null once the rule is gone. */
export interface ActivityAutomation {
    ruleId: string;
    name: string | null;
    linkable: boolean;
}

/** The firms by name between which a change moved an item's wait (8.4h); `toPerson`: it waits on somebody instead. */
export interface ActivityFirmWait {
    from: string | null;
    to: string | null;
    toPerson: boolean;
}

/** One entry of an item's Activity: a recorded change, or a comment. `automation`: a rule wrote it; `byAgent`: an agent did, by itself, as the entry's actor (6.3e); `firmWait`: it began or ended a wait on a firm. */
export type ActivityEntry = { automation?: ActivityAutomation; byAgent?: WritingAgent; firmWait?: ActivityFirmWait } & (
    | { kind: 'change'; id: string; createdAt: string; actorUserId: string | null; action: string; detailsJson: unknown }
    | { kind: 'comment'; id: string; createdAt: string; actorUserId: string; comment: { id: string; body: ItemTextDocument | null; askedAgent?: AskedAgent | null; drafted?: DraftedAnswer | null; editedAt: string | null } }
);

export interface ActivityPage {
    items: ActivityEntry[];
    pageInfo: { nextCursor?: string; hasNextPage: boolean };
}

/** How often a repeat comes round (A7d). */
export type RecurrenceFrequencyName = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
/** Why a repeat is on hold (A7d). */
export type RecurrenceHoldName = 'OWNER_NOT_ACTIVE' | 'OWNER_NOT_PERMITTED' | 'SOURCE_DELETED' | 'PROJECT_ARCHIVED' | 'ENDED' | 'HELD_BY_MEMBER' | 'FIELD_SET_UNMET' | 'SOURCE_TYPE_ARCHIVED';

/** A repeat as `GET /pm/work-items/:id/recurrence` returns it (A7d). */
export interface RecurrenceData {
    id: string;
    frequency: RecurrenceFrequencyName;
    interval: number;
    /** Weekly only: 0 (Sunday) to 6 (Saturday), sorted. */
    weekdays: number[];
    firstOn: string;
    endsOn: string | null;
    maxOccurrences: number | null;
    leadDays: number;
    nextOccurrenceOn: string | null;
    occurrenceCount: number;
    ownerUserId: string;
    heldAt: string | null;
    heldReason: RecurrenceHoldName | null;
    /** It makes no copy for now: whoever set it has no seat (8.1d). It goes on by itself once they have one. */
    ownerWithoutSeat?: true;
}

/** An item's place in a series: the repeat set on it, and the series it is an occurrence of (A7d). */
export interface WorkItemSeriesData {
    rule: RecurrenceData | null;
    occurrenceOf: { id: string; key: string; occurrenceOn: string | null } | null;
    /** Whether the viewer may set, change or stop the repeat (asked on the server). */
    viewer: { set: boolean; stop: boolean };
}

// ─── Reviews (A13) ────────────────────────────────────────────────────────

export type ReviewStepStatusValue = 'PENDING' | 'OPEN' | 'COMPLETED' | 'RETURNED' | 'SKIPPED' | 'WITHDRAWN';

/** One reviewer row of a step, as `GET …/pm/work-items/:id/review` returns it (A13a). */
export interface ReviewerData {
    userId: string;
    /** The recipient list they came from ("via Legal"), null when named directly (A13e). */
    viaRecipientListId: string | null;
    outcome: ReviewOutcomeValue | null;
    respondedAt: string | null;
    /** Decrypted for readers of the item. */
    responseText: string | null;
    /** The item's version when they responded: a later version is "changed since signed off". */
    itemVersionAt: number | null;
    withdrawnAt: string | null;
    withdrawnReason: string | null;
}

/** A recipient list a review step names (A13e). */
export interface ReviewStepListData {
    id: string;
    name: string;
    archived: boolean;
}

export interface ReviewStepData {
    id: string;
    position: number;
    name: string;
    mode: ReviewStepModeValue;
    dueInWorkingDays: number;
    status: ReviewStepStatusValue;
    openedAt: string | null;
    /** `YYYY-MM-DD`, set once when the step opens. */
    dueOn: string | null;
    endedAt: string | null;
    skippedByUserId: string | null;
    skipReason: string | null;
    /** The recipient lists it names; their people are asked when it opens. */
    lists: ReviewStepListData[];
    reviewers: ReviewerData[];
    pendingUserIds: string[];
    /** Open with nobody still asked: flagged, never completed. */
    noReviewersLeft: boolean;
}

export interface ReviewRoundData {
    id: string;
    number: number;
    status: ReviewRoundStatusValue;
    version: number;
    startedAt: string | null;
    startedByUserId: string | null;
    endedAt: string | null;
    endedByUserId: string | null;
    endReason: string | null;
    steps: ReviewStepData[];
}

/** What the review section offers the viewer, decided on the server (`reviewAffordances`). */
export interface ReviewViewerAffordances {
    editSteps: boolean;
    send: boolean;
    withdraw: boolean;
    skip: boolean;
    respondStepId: string | null;
}

/** `GET …/pm/work-items/:id/review`, and the answer of every review write. */
export interface WorkItemReviewData {
    workItemId: string;
    itemVersion: number;
    /** Newest first; the live round, when there is one, is first. */
    rounds: ReviewRoundData[];
    /** While a round is open, the open step's pending reviewers. */
    waitingOnReviewerIds: string[];
    viewer: ReviewViewerAffordances;
}

/** One default review step of a type (A13b), and the members and workspace lists it names. */
export interface TypeReviewStepData {
    id: string;
    position: number;
    name: string;
    mode: ReviewStepModeValue;
    dueInWorkingDays: number;
    memberIds: string[];
    recipientListIds: string[];
    /** The same lists with their names, archived ones included: those are not copied onto an item. */
    lists: ReviewStepListData[];
}

/** `GET`/`PUT …/pm/work-item-types/:typeId/review-steps` (A13b). */
export interface TypeReviewStepsData {
    typeId: string;
    /** Review must finish before an item of this type moves to Done; cancelling is never held. */
    reviewRequiredForDone: boolean;
    steps: TypeReviewStepData[];
}
