/**
 * WHICH RECORDS SAY THE CANARY'S WORD: every model of the PM module, either with
 * how to find the marked project's rows of it, or as belonging to no project, with
 * why (Islestone module 8.4a).
 *
 * `tests/guards/pm-canary-records.test.ts` reads the Prisma schema and fails for a
 * model in neither list, and for one in the second list that a foreign key or a
 * column joins to a project: a new record of a project gets its marked row in
 * `pm-canary-world.ts` before a read of it can ship unasked.
 * `tests/integration/pm-project-canary.test.ts` counts the rows, so an entry here
 * whose row nobody writes fails too.
 *
 * It is PURE, so the guard reads it with no database.
 */

/** A Prisma `where` that finds one project's rows of a model. */
export type RowsOf = (projectId: string) => Record<string, unknown>;

const ofProject: RowsOf = (projectId) => ({ projectId });
/** Through a relation of the model to one that holds the project's id. */
const through = (...path: readonly string[]): RowsOf => (projectId) => path.reduceRight<Record<string, unknown>>((inner, name) => ({ [name]: inner }), { projectId });
const either = (...ways: readonly RowsOf[]): RowsOf => (projectId) => ({ OR: ways.map((w) => w(projectId)) });

export const CANARY_RECORDS: Readonly<Record<string, RowsOf>> = {
    Project: (id) => ({ id }),
    ProjectKeyPrefix: ofProject,
    ProjectKeySequence: ofProject,
    ProjectMember: ofProject,
    // Work
    WorkItem: ofProject,
    WorkItemKeyAlias: ofProject,
    WorkItemRelation: either(through('from'), through('to')),
    WorkItemLabel: through('workItem'),
    WorkItemWatcher: through('workItem'),
    WorkItemLink: through('workItem'),
    PmComment: either(through('workItem'), through('page')),
    Mention: either(through('workItem'), through('page')),
    SearchVector: through('workItem'),
    WorkItemTransition: ofProject,
    CustomField: ofProject,
    CustomFieldOption: through('field'),
    CustomFieldValue: ofProject,
    WorkItemTypeField: ofProject,
    SavedView: ofProject,
    Milestone: ofProject,
    WorkItemTemplate: ofProject,
    WorkItemTemplateLabel: through('template'),
    WorkItemRecurrence: through('source'),
    // Reviews
    WorkItemReviewRound: through('workItem'),
    WorkItemReviewStep: through('round', 'workItem'),
    WorkItemReviewStepList: through('step', 'round', 'workItem'),
    WorkItemReviewer: through('step', 'round', 'workItem'),
    // Pages and files
    Page: ofProject,
    PageContent: through('page'),
    PageVersion: through('page'),
    PageWatcher: through('page'),
    PageItemMention: either(through('page'), through('workItem')),
    PageSearchVector: through('page'),
    Attachment: either(through('workItem'), through('page'), through('checkResult', 'record')),
    AttachmentSearchVector: either(through('attachment', 'workItem'), through('attachment', 'page')),
    StoredFile: (projectId) => ({ attachments: { some: { workItem: { projectId } } } }),
    // Checklists
    Checklist: ofProject,
    ChecklistVersion: through('checklist'),
    ChecklistSection: through('version', 'checklist'),
    ChecklistCheck: through('section', 'version', 'checklist'),
    ChecklistRecord: ofProject,
    CheckResult: through('record'),
    ChecklistSignOff: through('record'),
    // Reports, lists, time
    StatusReportDefinition: ofProject,
    StatusReport: ofProject,
    StatusReportSend: through('report'),
    RecipientList: ofProject,
    RecipientListMember: through('list'),
    TimeEntry: ofProject,
    BillableRate: ofProject,
    // Intake
    ProjectIntake: ofProject,
    IntakeNotifyMember: ofProject,
    IntakeForm: ofProject,
    IntakeRequest: ofProject,
    IntakeFollowUp: through('request'),
    IntakeBlockedSender: ofProject,
    IntakeInboundEmail: ofProject,
    // Automation and webhooks
    PmAutomationRule: ofProject,
    PmAutomationExecution: through('rule'),
    AutomationEvent: ofProject,
    AutomationCreatedWorkItem: through('workItem'),
    AutomationReviewStepAddition: through('round', 'workItem'),
    Webhook: ofProject,
    // A roadmap or a page shown to anyone with a link (8.4e).
    PublicLink: either(ofProject, through('page')),
    // A project a guest's invitation waits to open (8.4g).
    ProjectGuestInvite: ofProject,
    WebhookDelivery: through('webhook'),
    WebhookDeliveryAttempt: through('delivery', 'webhook'),
    // Agents
    DelegateSession: through('workItem'),
    DelegateEntry: through('session', 'workItem'),
    PmProposalResult: through('workItem'),
    PmPlanResult: ofProject,
    PmPlanResultRecord: through('planResult'),
    KnowledgeSource: either(through('workItem'), through('page')),
    // Mail
    EmailCommentAddress: through('workItem'),
    InboundCommentEmail: through('workItem'),
    ImportedChange: through('workItem'),
};

/** Models that name a record of a project by an id alone, with no relation Prisma can follow: how the marked world finds its rows. */
export const CANARY_RECORDS_BY_ID: Readonly<Record<string, (ids: Readonly<Record<string, string>>) => Record<string, unknown>>> = {
    FileUpload: (m) => ({ workItemId: m.workItemId }),
    CalendarSyncedEvent: (m) => ({ OR: [{ workItemId: m.workItemId }, { milestoneId: m.milestoneId }] }),
    WorkImport: (m) => ({ id: m.importId }),
    ImportStagedEntity: (m) => ({ workImportId: m.importId }),
    ImportPersonMatch: (m) => ({ workImportId: m.importId }),
    ImportedEntity: (m) => ({ recordId: m.workItemId }),
};

/** Models that belong to no project, with why. */
export const OF_NO_PROJECT: Readonly<Record<string, string>> = {
    Team: 'A team holds projects; its page shows the projects its reader sees.',
    WorkflowState: "A team's.",
    WorkItemType: "The workspace's.",
    Label: "The workspace's or a team's.",
    Cycle: "A team's, over the items of all its projects.",
    CycleSchedule: "A team's.",
    Goal: "The workspace's; what hangs from it is each reader's.",
    Initiative: "The workspace's; its projects are each reader's.",
    Dashboard: "A person's or the workspace's.",
    DashboardWidget: 'Its filter may name a project by its id.',
    ProjectTemplate: 'Copied out of a project, on purpose, into the workspace.',
    Timesheet: "A person's week; its lines are each reader's.",
    TimeOff: "A person's.",
    MemberCapacity: "A person's.",
    PmNotificationPreference: "A person's.",
    FirstStepsEnd: "A person's.",
    CalendarConnection: "A person's.",
    ChatConnection: "The workspace's.",
    ChatChannel: "The workspace's.",
    ChatIdentity: "A person's.",
    ImportSource: 'An address and a sealed token of the workspace.',
    ElectricalEquipment: "The workspace's register of equipment.",
    WorkingCalendar: "The workspace's or a team's.",
    WorkingCalendarHoliday: "A calendar's.",
    WorkItemTypeReviewStep: "A type's.",
    WorkItemTypeReviewStepReviewer: "A type's; it may name a list of the workspace.",
    WorkspaceExport: "What was exported and by whom, in counts; the files are read by the module's Owners alone (8.3a).",
    ApiKeyProjectLimit: "The projects a key names, read by whoever manages the workspace's keys (Platform's).",
    ApiIdempotentRequest: "An answer kept for the key that asked, sealed.",
    StoredFileRemoval: 'The storage address of a file that is gone.',
    TenantAutomationSettings: 'Numbers.',
    TenantAutomationUsage: 'Counts.',
    TenantCalendarSettings: 'A switch.',
    TenantElectricalDesignSettings: 'A switch.',
    TenantFileSettings: 'Numbers.',
    TenantFileUsage: 'Counts.',
    TenantPublicLinkSettings: 'A switch.',
    TenantGuestSettings: 'A switch and three words.',
    Firm: "A firm's name, one record for the whole workspace. An item that waits on one is a `WorkItem`.",
    FirmMember: 'Which firm a person is from, in every project alike.',
    TenantTimeSettings: 'A switch, a currency and a list of the workspace.',
    TenantWorkloadSettings: 'A number.',
};
