/**
 * What a row of each kind of the PM module's export holds (Islestone module 8.3a),
 * contract `inflect-pm-export/1`: the columns, as the select the export reads
 * with. `tests/guards/pm-export-covers-the-schema.test.ts` walks these against the
 * schema: a model or a column that is in none of them has to be in `./left-out.ts`
 * with its reason, so a new column is decided about and not forgotten.
 *
 * A row keeps the module's own names and ids, so what one row says of another can
 * be followed in the files. `plainRow` writes the values:
 *
 *   - an instant is ISO text, and a date without a time (`DATE_ONLY`) is
 *     `YYYY-MM-DD`;
 *   - a decimal and a big whole number are text, so no reader rounds them;
 *   - a document the module stores as JSON text (`…Json`) is that document;
 *   - an encrypted column is readable text: the database client opens it as it
 *     reads.
 *
 * A change of a row's shape is a new contract, never an edit of this one.
 */
import { Prisma } from '@prisma/client';

/** The person behind a user id, where the row outlives their membership. */
const NAME = { select: { name: true } } as const;

/**
 * The agent's proposal an item or a comment was made from, as `agent-entries` name it. With
 * `automaticAgentId` nobody approved it: that agent wrote it for the person the row names.
 */
const PROPOSED = { select: { proposalId: true, automaticAgentId: true }, orderBy: { id: 'asc' } } as const;

export const PERSON = {
    userId: true,
    status: true,
    role: true,
    createdAt: true,
    user: { select: { name: true, email: true } },
    moduleRoles: { where: { module: 'PM' }, select: { role: true } },
} satisfies Prisma.TenantMembershipSelect;

/** A firm and who is from it, its guests by name too: they are in no other row of the export (8.4h). */
export const FIRM = {
    id: true,
    firmName: true,
    retiredAt: true,
    createdByUserId: true,
    createdAt: true,
    updatedAt: true,
    people: { select: { userId: true, member: { select: { user: NAME } } }, orderBy: { userId: 'asc' } },
} satisfies Prisma.FirmSelect;

export const TIME_SETTINGS = { approvalRequired: true, approvalRecipientListId: true, currency: true } satisfies Prisma.TenantTimeSettingsSelect;
export const WORKLOAD_SETTINGS = { defaultWeeklyMinutes: true } satisfies Prisma.TenantWorkloadSettingsSelect;
export const FILE_SETTINGS = { maxFileBytes: true, maxWorkspaceBytes: true, attachmentsOn: true } satisfies Prisma.TenantFileSettingsSelect;
export const AUTOMATION_SETTINGS = { workspaceHourlyLimit: true, ruleHourlyLimit: true } satisfies Prisma.TenantAutomationSettingsSelect;
export const ELECTRICAL_SETTINGS = { enabled: true } satisfies Prisma.TenantElectricalDesignSettingsSelect;
export const CALENDAR_SYNC_SETTINGS = { syncEnabled: true } satisfies Prisma.TenantCalendarSettingsSelect;

export const TEAM = {
    id: true,
    name: true,
    estimateUnit: true,
    createdAt: true,
    updatedAt: true,
    workflowStates: { select: { id: true, name: true, category: true, sortKey: true, isDefault: true, archivedAt: true }, orderBy: { id: 'asc' } },
    cycleSchedule: { select: { enabled: true, lengthWeeks: true, firstStartsOn: true, upcomingCount: true, rollover: true } },
} satisfies Prisma.TeamSelect;

export const CALENDAR = {
    id: true,
    teamId: true,
    name: true,
    timeZone: true,
    workingWeekdays: true,
    createdAt: true,
    updatedAt: true,
    holidays: { select: { id: true, day: true, name: true }, orderBy: { day: 'asc' } },
} satisfies Prisma.WorkingCalendarSelect;

export const CYCLE = {
    id: true,
    teamId: true,
    number: true,
    name: true,
    startsOn: true,
    endsOn: true,
    completedAt: true,
    createdAt: true,
    updatedAt: true,
} satisfies Prisma.CycleSelect;

export const ITEM_TYPE = {
    id: true,
    name: true,
    icon: true,
    color: true,
    sortKey: true,
    archivedAt: true,
    reviewRequiredForDone: true,
    createdAt: true,
    updatedAt: true,
    reviewSteps: {
        select: { id: true, position: true, name: true, mode: true, dueInWorkingDays: true, reviewers: { select: { userId: true, recipientListId: true }, orderBy: { id: 'asc' } } },
        orderBy: { position: 'asc' },
    },
} satisfies Prisma.WorkItemTypeSelect;

export const TYPE_FIELD = { id: true, typeId: true, projectId: true, builtInField: true, customFieldId: true, requirement: true } satisfies Prisma.WorkItemTypeFieldSelect;

export const LABEL = { id: true, teamId: true, name: true, color: true, sortKey: true, createdAt: true, updatedAt: true } satisfies Prisma.LabelSelect;

export const RECIPIENT_LIST = {
    id: true,
    projectId: true,
    name: true,
    description: true,
    archivedAt: true,
    createdById: true,
    createdAt: true,
    updatedAt: true,
    members: { select: { userId: true }, orderBy: { userId: 'asc' } },
} satisfies Prisma.RecipientListSelect;

export const GOAL = {
    id: true,
    parentId: true,
    title: true,
    description: true,
    status: true,
    dueDate: true,
    leadUserId: true,
    health: true,
    healthSetAt: true,
    healthSetByUserId: true,
    archivedAt: true,
    archivedByUserId: true,
    createdByUserId: true,
    createdAt: true,
    updatedAt: true,
} satisfies Prisma.GoalSelect;

export const INITIATIVE = {
    id: true,
    goalId: true,
    name: true,
    description: true,
    status: true,
    dueDate: true,
    leadUserId: true,
    health: true,
    healthSetAt: true,
    healthSetByUserId: true,
    archivedAt: true,
    archivedByUserId: true,
    createdByUserId: true,
    createdAt: true,
    updatedAt: true,
} satisfies Prisma.InitiativeSelect;

export const PROJECT = {
    id: true,
    teamId: true,
    name: true,
    keyPrefix: true,
    dueDate: true,
    initiativeId: true,
    timeBillableByDefault: true,
    agentMonthlyTokenBudget: true,
    isSample: true,
    isPrivate: true,
    archivedAt: true,
    createdAt: true,
    updatedAt: true,
    // A guest of the project (8.4f) is not one of its people.
    people: { where: { guestLevel: null }, select: { userId: true }, orderBy: { userId: 'asc' } },
    intake: { select: { enabled: true, emailEnabled: true, recipientListId: true } },
    intakeNotifyMembers: { select: { userId: true }, orderBy: { userId: 'asc' } },
} satisfies Prisma.ProjectSelect;

export const KEY_PREFIX = { prefix: true, projectId: true, createdAt: true, retiredAt: true } satisfies Prisma.ProjectKeyPrefixSelect;

export const MILESTONE = { id: true, projectId: true, name: true, dueDate: true, sortKey: true, createdAt: true, updatedAt: true } satisfies Prisma.MilestoneSelect;

export const CUSTOM_FIELD = {
    id: true,
    projectId: true,
    name: true,
    type: true,
    sortKey: true,
    archivedAt: true,
    createdAt: true,
    updatedAt: true,
    options: { select: { id: true, name: true, color: true, sortKey: true, archivedAt: true }, orderBy: { id: 'asc' } },
} satisfies Prisma.CustomFieldSelect;

export const ITEM = {
    id: true,
    teamId: true,
    projectId: true,
    number: true,
    typeId: true,
    title: true,
    description: true,
    descriptionJson: true,
    stateId: true,
    stateCategory: true,
    priority: true,
    assigneeId: true,
    waitingOnUserId: true,
    waitingOnFirmId: true,
    answerCommentId: true,
    delegateAgentId: true,
    createdByUserId: true,
    createdBy: NAME,
    parentId: true,
    sortKey: true,
    startDate: true,
    dueDate: true,
    startedAt: true,
    completedAt: true,
    cancelledAt: true,
    cycleId: true,
    milestoneId: true,
    goalId: true,
    recurrenceId: true,
    occurrenceOn: true,
    estimatePoints: true,
    estimateMinutes: true,
    /** What a reviewer's `itemVersionAt` is compared with. */
    version: true,
    createdAt: true,
    updatedAt: true,
    labels: { select: { labelId: true }, orderBy: { labelId: 'asc' } },
    watchers: { select: { userId: true }, orderBy: { userId: 'asc' } },
    customFieldValues: {
        select: { fieldId: true, fieldType: true, textValue: true, numberValue: true, dateValue: true, boolValue: true, optionId: true, userId: true },
        orderBy: { id: 'asc' },
    },
    /** The item itself, where an agent proposed it. */
    pmProposalResults: { ...PROPOSED, where: { commentId: null } },
} satisfies Prisma.WorkItemSelect;

export const ITEM_LINK = { id: true, workItemId: true, type: true, location: true, title: true, createdByUserId: true, createdAt: true } satisfies Prisma.WorkItemLinkSelect;
export const ITEM_RELATION = { id: true, type: true, fromId: true, toId: true, createdByUserId: true, createdAt: true } satisfies Prisma.WorkItemRelationSelect;
export const ITEM_OLD_KEY = { projectId: true, number: true, workItemId: true, createdAt: true } satisfies Prisma.WorkItemKeyAliasSelect;

export const ITEM_CHANGE = {
    id: true,
    workItemId: true,
    projectId: true,
    teamId: true,
    stateId: true,
    stateCategory: true,
    fromStateCategory: true,
    cycleId: true,
    milestoneId: true,
    waitingOnUserId: true,
    waitingOnFirmId: true,
    estimatePoints: true,
    estimateMinutes: true,
    startDate: true,
    fromStartDate: true,
    dueDate: true,
    fromDueDate: true,
    datesRecorded: true,
    datesOnly: true,
    deleted: true,
    at: true,
    importId: true,
} satisfies Prisma.WorkItemTransitionSelect;

export const IMPORTED_CHANGE = { id: true, workItemId: true, workImportId: true, occurredAt: true, ordinal: true, changeEncrypted: true } satisfies Prisma.ImportedChangeSelect;

export const REPEAT = {
    id: true,
    sourceWorkItemId: true,
    frequency: true,
    interval: true,
    weekdays: true,
    firstOn: true,
    endsOn: true,
    maxOccurrences: true,
    leadDays: true,
    nextOccurrenceOn: true,
    occurrenceCount: true,
    ownerUserId: true,
    heldAt: true,
    heldReason: true,
    createdAt: true,
    updatedAt: true,
} satisfies Prisma.WorkItemRecurrenceSelect;

export const REVIEW = {
    id: true,
    workItemId: true,
    number: true,
    status: true,
    startedByUserId: true,
    startedAt: true,
    endedAt: true,
    endedByUserId: true,
    endReason: true,
    createdById: true,
    createdAt: true,
    steps: {
        select: {
            id: true,
            position: true,
            name: true,
            mode: true,
            dueInWorkingDays: true,
            status: true,
            openedAt: true,
            dueOn: true,
            endedAt: true,
            skippedByUserId: true,
            skipReason: true,
            lists: { select: { recipientListId: true }, orderBy: { recipientListId: 'asc' } },
            reviewers: {
                select: {
                    id: true,
                    userId: true,
                    user: NAME,
                    viaRecipientListId: true,
                    outcome: true,
                    respondedAt: true,
                    responseText: true,
                    itemVersionAt: true,
                    withdrawnAt: true,
                    withdrawnReason: true,
                    addedById: true,
                },
                orderBy: { id: 'asc' },
            },
        },
        orderBy: { position: 'asc' },
    },
} satisfies Prisma.WorkItemReviewRoundSelect;

export const COMMENT = {
    id: true,
    workItemId: true,
    pageId: true,
    parentCommentId: true,
    authorUserId: true,
    author: NAME,
    body: true,
    bodyJson: true,
    anchorFrom: true,
    anchorTo: true,
    resolvedAt: true,
    resolvedByUserId: true,
    editedAt: true,
    createdAt: true,
    updatedAt: true,
    pmProposalResults: PROPOSED,
} satisfies Prisma.PmCommentSelect;

export const MENTION = { id: true, workItemId: true, pageId: true, commentId: true, mentionedUserId: true, mentionedById: true, createdAt: true } satisfies Prisma.MentionSelect;

export const PAGE = {
    id: true,
    projectId: true,
    parentId: true,
    sortKey: true,
    title: true,
    kind: true,
    canvasKind: true,
    createdByUserId: true,
    contentUpdatedAt: true,
    createdAt: true,
    updatedAt: true,
    content: { select: { contentJson: true, plainText: true, schemaRevision: true, contributorIds: true } },
} satisfies Prisma.PageSelect;

export const PAGE_VERSION = {
    id: true,
    pageId: true,
    number: true,
    origin: true,
    name: true,
    contentJson: true,
    schemaRevision: true,
    createdByUserId: true,
    contributorIds: true,
    createdAt: true,
} satisfies Prisma.PageVersionSelect;

export const FILE = {
    id: true,
    parent: true,
    workItemId: true,
    pageId: true,
    commentId: true,
    checkResultId: true,
    checklistRecordId: true,
    placement: true,
    createdByUserId: true,
    createdAt: true,
    storedFile: {
        select: {
            id: true,
            fileName: true,
            contentType: true,
            byteCount: true,
            sha256: true,
            check: true,
            checkedAt: true,
            allowedAt: true,
            allowedByUserId: true,
            allowReason: true,
            uploadedByUserId: true,
        },
    },
} satisfies Prisma.AttachmentSelect;

export const TIME_ENTRY = {
    id: true,
    userId: true,
    user: NAME,
    workItemId: true,
    projectId: true,
    workDate: true,
    minutes: true,
    source: true,
    billable: true,
    frozenRateMinor: true,
    frozenRateLevel: true,
    description: true,
    createdByUserId: true,
    createdAt: true,
    updatedAt: true,
} satisfies Prisma.TimeEntrySelect;

export const TIMESHEET = {
    id: true,
    userId: true,
    user: NAME,
    weekStart: true,
    status: true,
    submittedAt: true,
    decidedAt: true,
    decidedByUserId: true,
    returnExplanation: true,
    createdAt: true,
    updatedAt: true,
} satisfies Prisma.TimesheetSelect;

export const RATE = { id: true, level: true, projectId: true, userId: true, hourlyRateMinor: true, effectiveFrom: true, createdByUserId: true, createdAt: true } satisfies Prisma.BillableRateSelect;
export const CAPACITY = { id: true, userId: true, effectiveFrom: true, weeklyMinutes: true, calendarTeamId: true, createdByUserId: true, createdAt: true, updatedAt: true } satisfies Prisma.MemberCapacitySelect;
export const TIME_OFF = { id: true, userId: true, day: true, minutes: true, createdByUserId: true, updatedByUserId: true, createdAt: true, updatedAt: true } satisfies Prisma.TimeOffSelect;

export const CHECKLIST = {
    id: true,
    projectId: true,
    name: true,
    currentVersionNumber: true,
    recipientListId: true,
    archivedAt: true,
    archivedByUserId: true,
    createdByUserId: true,
    createdAt: true,
    updatedAt: true,
} satisfies Prisma.ChecklistSelect;

export const CHECKLIST_VERSION = {
    id: true,
    checklistId: true,
    number: true,
    name: true,
    description: true,
    contentHash: true,
    createdByUserId: true,
    createdAt: true,
    sections: {
        select: {
            id: true,
            sectionKey: true,
            position: true,
            title: true,
            signOffRequired: true,
            defaultSignerUserId: true,
            checks: {
                select: { id: true, checkKey: true, position: true, title: true, guidanceText: true, evidenceRequired: true, failNeedsWorkItem: true, notApplicableAllowed: true, workItemTypeId: true },
                orderBy: { position: 'asc' },
            },
        },
        orderBy: { position: 'asc' },
    },
} satisfies Prisma.ChecklistVersionSelect;

export const CHECKLIST_RECORD = {
    id: true,
    projectId: true,
    checklistId: true,
    versionId: true,
    workItemId: true,
    name: true,
    status: true,
    recipientListId: true,
    startedByUserId: true,
    startedAt: true,
    completedByUserId: true,
    completedAt: true,
    cancelledByUserId: true,
    cancelledAt: true,
    cancelReasonText: true,
    contentHash: true,
    supersedesChecklistRecordId: true,
    updatedAt: true,
    results: {
        select: { id: true, versionId: true, checkId: true, removedInVersionNumber: true, value: true, remark: true, workItemId: true, workItemOpenedHere: true, recordedByUserId: true, recordedAt: true },
        orderBy: { id: 'asc' },
    },
    signOffs: {
        select: { id: true, versionId: true, sectionId: true, signerUserId: true, signedByUserId: true, signedAt: true, resultsHash: true, supersededAt: true, carriedFromSignOffId: true, createdAt: true },
        orderBy: { id: 'asc' },
    },
} satisfies Prisma.ChecklistRecordSelect;

export const INTAKE_FORM = {
    id: true,
    projectId: true,
    name: true,
    access: true,
    publishedAt: true,
    archivedAt: true,
    definitionJson: true,
    definitionVersion: true,
    dailyCap: true,
    createdByUserId: true,
    createdAt: true,
    updatedAt: true,
} satisfies Prisma.IntakeFormSelect;

export const INTAKE_REQUEST = {
    id: true,
    projectId: true,
    channel: true,
    formId: true,
    formDefinitionVersion: true,
    status: true,
    title: true,
    requestBody: true,
    answersJson: true,
    requesterUserId: true,
    requesterDisplayName: true,
    requesterAddress: true,
    updatesRequested: true,
    updatesConfirmedAt: true,
    senderCheck: true,
    attachmentsDropped: true,
    snoozedUntil: true,
    snoozedByUserId: true,
    decidedAt: true,
    decidedByUserId: true,
    declineReason: true,
    declineExplanation: true,
    internalRemark: true,
    workItemId: true,
    mergedIntoWorkItemId: true,
    mergedIntoRequestId: true,
    createdAt: true,
    updatedAt: true,
    followUps: { select: { id: true, followUpBody: true, attachmentsDropped: true, createdAt: true }, orderBy: { id: 'asc' } },
} satisfies Prisma.IntakeRequestSelect;

export const STATUS_REPORT_DEFINITION = {
    id: true,
    projectId: true,
    name: true,
    frequency: true,
    sections: true,
    ownerUserId: true,
    recipientListId: true,
    autoDraft: true,
    createdByUserId: true,
    archivedAt: true,
    archivedByUserId: true,
    createdAt: true,
    updatedAt: true,
} satisfies Prisma.StatusReportDefinitionSelect;

export const STATUS_REPORT = {
    id: true,
    projectId: true,
    definitionId: true,
    name: true,
    periodFrom: true,
    periodTo: true,
    revision: true,
    contentJson: true,
    factsJson: true,
    factsReadAt: true,
    createdByUserId: true,
    createdAt: true,
    filedAt: true,
    filedByUserId: true,
    contentHash: true,
    send: { select: { recipientListId: true, createdAt: true, sentAt: true, peopleCount: true, emailCount: true } },
} satisfies Prisma.StatusReportSelect;

export const AUTOMATION_RULE = {
    id: true,
    projectId: true,
    name: true,
    description: true,
    status: true,
    heldAt: true,
    holdReason: true,
    triggerEvent: true,
    triggerFilterJson: true,
    conditionJson: true,
    scheduleConfigJson: true,
    actionType: true,
    actionConfigJson: true,
    asksAsUserId: true,
    nextRuleId: true,
    elseRuleId: true,
    nextRuleDelayMinutes: true,
    timeoutMinutes: true,
    priority: true,
    lastExecutedAt: true,
    createdByUserId: true,
    updatedByUserId: true,
    createdAt: true,
    updatedAt: true,
} satisfies Prisma.PmAutomationRuleSelect;

export const ITEM_TEMPLATE = {
    id: true,
    projectId: true,
    name: true,
    title: true,
    description: true,
    descriptionJson: true,
    typeId: true,
    priority: true,
    assigneeId: true,
    dueInDays: true,
    estimatePoints: true,
    estimateMinutes: true,
    customFieldValuesJson: true,
    subItemsJson: true,
    sortKey: true,
    archivedAt: true,
    createdByUserId: true,
    createdAt: true,
    updatedAt: true,
    labels: { select: { labelId: true }, orderBy: { labelId: 'asc' } },
} satisfies Prisma.WorkItemTemplateSelect;

export const PROJECT_TEMPLATE = { id: true, name: true, contentJson: true, contentVersion: true, sortKey: true, archivedAt: true, createdByUserId: true, createdAt: true, updatedAt: true } satisfies Prisma.ProjectTemplateSelect;

export const VIEW = { id: true, name: true, visibility: true, projectId: true, layout: true, configJson: true, createdByUserId: true, createdAt: true, updatedAt: true } satisfies Prisma.SavedViewSelect;

export const DASHBOARD = {
    id: true,
    name: true,
    visibility: true,
    createdByUserId: true,
    createdAt: true,
    updatedAt: true,
    widgets: { select: { id: true, type: true, title: true, configJson: true, x: true, y: true, w: true, h: true }, orderBy: { id: 'asc' } },
} satisfies Prisma.DashboardSelect;

export const WEBHOOK = { id: true, projectId: true, name: true, urlHost: true, eventNames: true, status: true, createdByUserId: true, updatedByUserId: true, createdAt: true, updatedAt: true } satisfies Prisma.WebhookSelect;

export const EQUIPMENT = { id: true, kind: true, manufacturer: true, model: true, valuesJson: true, remark: true, createdAt: true, updatedAt: true } satisfies Prisma.ElectricalEquipmentSelect;

export const AGENT_SESSION = {
    id: true,
    workItemId: true,
    agentId: true,
    status: true,
    invocation: true,
    startedByUserId: true,
    startedByRuleId: true,
    createdAt: true,
    pickedUpAt: true,
    endedAt: true,
    endReason: true,
    endedByUserId: true,
} satisfies Prisma.DelegateSessionSelect;

export const AGENT_ENTRY = { id: true, sessionId: true, seq: true, kind: true, authorUserId: true, entryText: true, proposalId: true, commentId: true, createdAt: true } satisfies Prisma.DelegateEntrySelect;

export const IMPORT = {
    id: true,
    importSourceId: true,
    sourceKind: true,
    sourceWorkspaceId: true,
    status: true,
    outcomeCountsJson: true,
    startedByUserId: true,
    actingUserId: true,
    importStartedAt: true,
    completedAt: true,
    undoneAt: true,
    undoneByUserId: true,
    previousImportId: true,
    createdAt: true,
} satisfies Prisma.WorkImportSelect;

export const IMPORTED_RECORD = {
    id: true,
    sourceKind: true,
    sourceWorkspaceId: true,
    entityKind: true,
    sourceEntityId: true,
    sourceKey: true,
    recordId: true,
    firstImportId: true,
    lastImportId: true,
    createdAt: true,
    updatedAt: true,
} satisfies Prisma.ImportedEntitySelect;

/** The columns that hold a date without a time. The guard holds the list against the schema's `@db.Date`. */
export const DATE_ONLY: ReadonlySet<string> = new Set([
    'dateValue',
    'day',
    'dueDate',
    'dueOn',
    'effectiveFrom',
    'endsOn',
    'firstOn',
    'firstStartsOn',
    'fromDueDate',
    'fromStartDate',
    'nextOccurrenceOn',
    'occurrenceOn',
    'periodFrom',
    'periodTo',
    'snoozedUntil',
    'startDate',
    'startsOn',
    'weekStart',
    'workDate',
]);

/** A stored document's text as the document. Text that is no document stays text: an export refuses nothing it can hand over. */
function documentOf(text: string): unknown {
    try {
        return JSON.parse(text) as unknown;
    } catch {
        return text;
    }
}

function plainValue(key: string, value: unknown): unknown {
    if (value === null || value === undefined) return null;
    if (value instanceof Date) return DATE_ONLY.has(key) ? value.toISOString().slice(0, 10) : value.toISOString();
    if (typeof value === 'bigint') return value.toString();
    if (typeof value === 'string') return key.endsWith('Json') ? documentOf(value) : value;
    if (Prisma.Decimal.isDecimal(value)) return value.toString();
    // A JSON column is a document already, and its own keys are the module's text.
    if (key.endsWith('Json')) return value;
    if (Array.isArray(value)) return value.map((v) => plainValue('', v));
    if (typeof value === 'object') return plainRow(value as Record<string, unknown>);
    return value;
}

/** A stored row as the export writes it. */
export function plainRow(row: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, plainValue(key, value)]));
}
