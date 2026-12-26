/**
 * What the PM module's export leaves out, and why (Islestone module 8.3a). Every
 * model of the module's schema is either read by a kind of `inflect-pm-export/1`
 * (`./shapes.ts`) or named here, and so is every column of a model that is read.
 * `tests/guards/pm-export-covers-the-schema.test.ts` holds both lists against the
 * schema.
 *
 * The rule for a new table: work a person of the workspace would miss belongs in
 * the export. A secret, somebody's private thing, a queue, a cache and what the
 * module works out by itself do not.
 */

export const MODELS_LEFT_OUT: Readonly<Record<string, string>> = {
    // Secrets and connections: they work for this installation alone.
    ApiKeyProjectLimit: 'The projects an API key is limited to. The keys are secrets and stay here, and a limit says nothing without its key.',
    CalendarConnection: "A person's own calendar account, with its token.",
    CalendarSyncedEvent: "What was written into a person's own calendar.",
    ChatConnection: 'The connection to a chat workspace, with its token.',
    ChatChannel: 'A channel of that connection, which names nothing outside it.',
    ChatIdentity: "A person's own account in the chat workspace.",
    EmailCommentAddress: "A person's own reply address, kept as a hash.",
    PublicLink: 'An address on this installation that shows a roadmap or a page to anyone, kept as a hash. What it shows is in the export.',
    TenantPublicLinkSettings: 'Whether such addresses may be made here.',
    ImportSource: 'A connected source with its credential. What was imported from it is in `imports` and `imported-records`.',

    // One person's own, which nobody else reads in the module either.
    PmNotificationPreference: "A person's own choice of notifications.",
    FirstStepsEnd: "That a person closed the first steps on their own My Work, or did them all.",
    PageWatcher: 'Who follows a page: a personal choice about notifications. Who follows an item is in `items`, because the item shows it.',

    // Queues, retries and bookkeeping: empty or meaningless outside a running installation.
    ApiIdempotentRequest: 'Answers kept a day, so that a repeated API request is not carried out twice.',
    AutomationEvent: 'Events that wait for the rules listening to them.',
    PmAutomationExecution: 'The runs of the rules, deleted by age. The rules themselves are in `automation-rules`.',
    AutomationCreatedWorkItem: 'Keeps a rule from making the same item twice. The items are in `items`.',
    AutomationReviewStepAddition: 'Keeps a rule from adding the same review step twice. The steps are in `reviews`.',
    TenantAutomationUsage: 'Counters of rule runs an hour, kept two days.',
    FileUpload: 'Uploads that are under way.',
    StoredFileRemoval: 'Files that wait to be removed from the store.',
    TenantFileUsage: 'A running total of the bytes of the files.',
    InboundCommentEmail: 'Received emails that wait to become comments. The comments are in `comments`.',
    IntakeInboundEmail: 'Received emails that wait to become requests. The requests are in `intake-requests`.',
    ImportStagedEntity: 'A copy of what an import read at its source, deleted once the import ends. The records it made are in the export.',
    ImportPersonMatch: "Whom a person at an import's source was matched with, deleted once the import ends.",
    PmProposalResult: "Keeps an agent's approved proposal from being carried out twice. What it made is in the export.",
    PmPlanResult: "Keeps an agent's approved plan from being carried out twice. What it made is in the export.",
    PmPlanResultRecord: 'The records of such a plan, each in the export itself.',
    ProjectKeySequence: "The counter behind a project's item numbers. The numbers are in `items`.",
    WebhookDelivery: 'Sent notices with copies of their payloads, deleted by age. The webhooks are in `webhooks`.',
    WebhookDeliveryAttempt: 'The attempts of those.',
    WorkspaceExport: 'The exports themselves.',

    // Worked out by the module from what is in the export.
    SearchVector: 'The search index of the items and their comments.',
    PageSearchVector: 'The search index of the pages.',
    AttachmentSearchVector: "The search index of the files' names.",
    KnowledgeSource: 'The state of the index for search by meaning.',
    PageItemMention: 'Which items a page names, worked out from its content.',

    // Hashes nobody can read back.
    IntakeBlockedSender: 'Addresses a project takes no requests from, kept as hashes only.',
};

/** `tenantId` is in no row: a file holds one workspace. */
export const COLUMNS_LEFT_OUT_EVERYWHERE: readonly string[] = ['tenantId'];

const SAVES = 'Counts the saves, for the refusal of a change made on an old copy.';
const PARENT = 'The row it is nested in says it.';
const ORDER = 'A row number of the table. The order is kept.';

export const COLUMNS_LEFT_OUT: Readonly<Record<string, Readonly<Record<string, string>>>> = {
    Attachment: {
        storedFileId: 'The file is nested, with its id.',
        packSourceJson: 'What a documentation pack was drawn from, to know when it is out of date.',
        deletedAt: 'A deleted file is not in the export.',
        deletionId: 'A deleted file is not in the export.',
    },
    ChecklistCheck: { versionId: PARENT, sectionId: PARENT },
    ChecklistRecord: { version: SAVES },
    ChecklistSection: { versionId: PARENT, contentHash: 'Compares a section with the one of another version. The whole version has its own hash.' },
    ChecklistSignOff: { recordId: PARENT },
    CheckResult: { recordId: PARENT, version: SAVES },
    CustomFieldOption: { fieldId: PARENT, createdAt: ORDER, updatedAt: SAVES },
    CustomFieldValue: { id: ORDER, projectId: PARENT, workItemId: PARENT, createdAt: ORDER },
    Cycle: { fromSchedule: 'Whether the schedule made it, so that it may move it.' },
    CycleSchedule: { id: ORDER, teamId: PARENT, createdAt: ORDER, updatedAt: SAVES },
    Dashboard: { version: SAVES },
    DashboardWidget: { dashboardId: PARENT },
    DelegateSession: {
        lastSignAt: 'The state of a running session.',
        lastSeq: 'The state of a running session.',
        waitsSince: 'The state of a running session.',
        runsHere: 'The state of a running session.',
        runRequestId: 'The state of a running session.',
        runGivenSeq: 'The state of a running session.',
        startRefusal: 'The state of a running session.',
    },
    ElectricalEquipment: { version: SAVES },
    Goal: { version: SAVES, deletedAt: 'A deleted goal is not in the export.', deletedByUserId: 'A deleted goal is not in the export.', deletionId: 'A deleted goal is not in the export.' },
    ImportedEntity: { importedVersion: 'Tells an import whether the record was changed since.', contentHash: 'Tells an import whether the source was changed since.', undoneAt: 'A record whose import was undone is not in the export.' },
    ImportedChange: { createdAt: 'When the import wrote it. `occurredAt` is when it happened.' },
    Initiative: { version: SAVES, deletedAt: 'A deleted initiative is not in the export.', deletedByUserId: 'A deleted initiative is not in the export.', deletionId: 'A deleted initiative is not in the export.' },
    IntakeFollowUp: { requestId: PARENT, sourceDedupeHash: 'Keeps the same email from being taken twice.' },
    IntakeForm: { publicId: 'The address of a public form: whoever holds it may send a request.', version: SAVES },
    IntakeNotifyMember: { projectId: PARENT, createdAt: ORDER },
    IntakeRequest: {
        requesterAddressHash: 'The address is there as text.',
        confirmTokenHash: 'A token.',
        formTokenNonce: 'A token.',
        replyToken: 'A token: whoever holds it may answer in the name of the requester.',
        sourceDedupeHash: 'Keeps the same email from being taken twice.',
        version: SAVES,
    },
    Label: { deletionStartedAt: 'A label being deleted is not in the export.' },
    MemberCapacity: { version: SAVES },
    Page: { version: SAVES, deletedAt: 'A deleted page is not in the export.', deletedByUserId: 'A deleted page is not in the export.', deletionId: 'A deleted page is not in the export.' },
    PageContent: {
        id: ORDER,
        pageId: PARENT,
        yjsState: 'The state the editors merge their changes in, readable by the editor alone. `contentJson` is the same content.',
        stateBytes: 'The size of that state.',
        editingSince: 'The state of a running edit.',
        updatedAt: '`contentUpdatedAt` of the page says it.',
    },
    PageVersion: { yjsState: 'The state the editors merge their changes in. `contentJson` is the same content.' },
    PmAutomationRule: { nextFireAt: 'Worked out from the schedule.', consecutiveFailures: 'Holds a rule that keeps failing.', version: SAVES, deletedAt: 'A deleted rule is not in the export.' },
    PmComment: { deletedAt: 'A deleted comment is not in the export.' },
    Project: { version: SAVES, accessCleanupAskedAt: 'That a job still has to take off the work whoever lost the project.', deletedAt: 'A deleted project is not in the export.', deletedByUserId: 'A deleted project is not in the export.', purgedAt: 'A deleted project is not in the export.' },
    ProjectIntake: {
        id: ORDER,
        projectId: PARENT,
        emailToken: 'A part of the address that takes requests by email: whoever holds it may send one.',
        emailTokenRotatedAt: 'When that part was changed.',
        createdAt: ORDER,
        updatedAt: SAVES,
    },
    ProjectMember: { projectId: PARENT, addedById: 'Who put a person in the project is in the audit trail.', guestLevel: "A guest's, who is of another company and not one of the project's people (8.4f).", createdAt: ORDER },
    RecipientListMember: { listId: PARENT, addedById: 'Who put a person on the list is in the audit trail.', createdAt: ORDER },
    StatusReport: { version: SAVES, updatedAt: SAVES },
    StatusReportDefinition: { autoDraftedTo: 'How far the schedule has got.', version: SAVES },
    StatusReportSend: { id: ORDER, reportId: PARENT },
    StoredFile: {
        storageKey: 'Where the store keeps the bytes. The file is fetched through the app.',
        thumbnailKey: 'Where the store keeps a smaller copy.',
        previewKey: 'Where the store keeps a smaller copy.',
        imageWidth: 'Of the picture itself.',
        imageHeight: 'Of the picture itself.',
        provider: 'Which store keeps the bytes.',
        checkEngine: 'The malware scanner that read it.',
        checkAttempts: 'The state of the check.',
        nextCheckAt: 'The state of the check.',
        createdAt: '`createdAt` of the row it is nested in says it.',
        updatedAt: SAVES,
    },
    TenantAutomationSettings: { version: SAVES, createdAt: ORDER, updatedAt: SAVES },
    TenantCalendarSettings: { version: SAVES, createdAt: ORDER, updatedAt: SAVES },
    TenantElectricalDesignSettings: { version: SAVES, createdAt: ORDER, updatedAt: SAVES },
    TenantFileSettings: { version: SAVES, createdAt: ORDER, updatedAt: SAVES },
    TenantTimeSettings: { version: SAVES, updatedAt: SAVES },
    TenantWorkloadSettings: { version: SAVES, createdAt: ORDER, updatedAt: SAVES },
    TimeEntry: { timerStartedAt: 'A running timer is not in the export.', version: SAVES },
    TimeOff: { offType: 'Why somebody was away can be about their health. The days and hours are in the export; the reason stays in the module, where the person and whoever plans capacity read it.', version: SAVES },
    Timesheet: { version: SAVES },
    Webhook: {
        urlEncrypted: 'The full address often carries a secret. Its host is in the export.',
        signingSecretEncrypted: 'A secret.',
        previousSigningSecretEncrypted: 'A secret.',
        previousSigningSecretEndsAt: 'Until when that secret works.',
        heldAt: 'The state of the sending.',
        holdReason: 'The state of the sending.',
        heldEventCount: 'The state of the sending.',
        consecutiveFailures: 'The state of the sending.',
        failingSince: 'The state of the sending.',
        lastSucceededAt: 'The state of the sending.',
        version: SAVES,
        deletedAt: 'A deleted webhook is not in the export.',
    },
    WorkImport: {
        scopeEncrypted: "What was chosen at the source, in the source's own terms.",
        mappingEncrypted: "How the source's fields were matched, in the source's own terms.",
        csvFileId: 'The uploaded file, deleted once the import ends.',
        dryRunCountsJson: 'The counts of the trial. `outcomeCountsJson` holds those of the import.',
        cursorJson: 'The state of a running import.',
        stagedCount: 'The state of a running import.',
        failureCode: 'The state of a running import.',
        stoppedByUserId: 'The state of a running import.',
        checkedAt: 'The state of a running import.',
        progressedAt: 'The state of a running import.',
        deletionId: 'The state of an undo.',
        stagedPurgedAt: 'The state of the clean-up.',
        version: SAVES,
        updatedAt: SAVES,
    },
    WorkItem: { priorityRank: 'The priority as a number.', deletedAt: 'A deleted item is not in the export.', deletedByUserId: 'A deleted item is not in the export.', deletionId: 'A deleted item is not in the export.' },
    WorkItemLabel: { workItemId: PARENT, createdAt: ORDER },
    WorkItemReviewRound: { version: SAVES },
    WorkItemReviewStep: { roundId: PARENT, workItemId: PARENT, createdAt: ORDER },
    WorkItemReviewStepList: { stepId: PARENT, createdAt: ORDER },
    WorkItemReviewer: { stepId: PARENT, roundId: PARENT, workItemId: PARENT, createdAt: ORDER },
    WorkItemTemplateLabel: { templateId: PARENT, createdAt: ORDER },
    WorkItemTypeField: { createdAt: ORDER, updatedAt: SAVES },
    WorkItemTypeReviewStep: { typeId: PARENT, createdAt: ORDER },
    WorkItemTypeReviewStepReviewer: { id: ORDER, stepId: PARENT, createdAt: ORDER },
    WorkItemWatcher: { workItemId: PARENT, createdAt: ORDER },
    WorkflowState: { teamId: PARENT, createdAt: ORDER, updatedAt: SAVES },
    WorkingCalendar: { version: SAVES },
    WorkingCalendarHoliday: { calendarId: PARENT, createdAt: ORDER },
};
