/**
 * Which parts of a cross-domain dashboard payload belong to which domain.
 *
 * `get_compliance_posture` and `get_tenant_context` are the two MCP tools whose
 * result spans domains the tool's own gate does not cover: a `controls.view`
 * check lets the call through, and the payload then carries risk counts, evidence
 * pressure, policy and vendor summaries with it. Gating the CALL would leave an
 * agent reading, out of a controls tool, exactly the rows its principal is
 * forbidden — which is the read half of the confused deputy and the half the
 * data actually leaves through.
 *
 * So the sections are declared here, once, and the funnel removes the ones the
 * acting context cannot see. Shared by both tools because both read the same
 * `DashboardRepository.getStats` shape; keeping one list means a new stat cannot
 * be classified in one tool and forgotten in the other.
 */
import type { PermissionKey } from '@/lib/security/permission-key';

import type { McpRedactionRule, McpRowRedactionRule } from './types';

/** `getStats` fields, by the domain each counts. */
const STATS_BY_DOMAIN = {
    'risks.view': ['stats.risks', 'stats.highRisks'],
    'evidence.view': ['stats.evidence', 'stats.pendingEvidence', 'stats.overdueEvidence'],
    'tasks.view': ['stats.openTasks'],
    // `db.finding.count` — the findings register's count, so the register's own
    // key (#4574), not `audits.view` (#5384).
    'findings.view': ['stats.openFindings'],
} as const;

/**
 * The executive payload: the stats above plus the per-domain aggregate blocks.
 *
 * `controlCoverage` and `stats.controls` are deliberately absent — `controls.view`
 * is the tool's own gate, so a context that reaches the payload at all holds it,
 * and a rule that can never fire is a rule that misleads its next reader.
 */
export const EXECUTIVE_DASHBOARD_REDACTION: readonly McpRedactionRule[] = [
    { key: 'risks.view', paths: [...STATS_BY_DOMAIN['risks.view'], 'riskBySeverity', 'riskByStatus'] },
    { key: 'evidence.view', paths: [...STATS_BY_DOMAIN['evidence.view'], 'evidenceExpiry'] },
    { key: 'tasks.view', paths: [...STATS_BY_DOMAIN['tasks.view'], 'taskSummary'] },
    { key: 'findings.view', paths: [...STATS_BY_DOMAIN['findings.view']] },
    { key: 'policies.view', paths: ['policySummary'] },
    { key: 'vendors.view', paths: ['vendorSummary'] },
];

/** The `{ stats, recentActivity }` payload — the stats half. */
export const TENANT_CONTEXT_REDACTION: readonly McpRedactionRule[] = [
    { key: 'risks.view', paths: [...STATS_BY_DOMAIN['risks.view']] },
    { key: 'evidence.view', paths: [...STATS_BY_DOMAIN['evidence.view']] },
    { key: 'tasks.view', paths: [...STATS_BY_DOMAIN['tasks.view']] },
    { key: 'findings.view', paths: [...STATS_BY_DOMAIN['findings.view']] },
];

/**
 * Reads that are a DISJUNCTION of keys, by name (#5384). A group in
 * `ACTIVITY_DOMAIN_ENTITIES` keyed by one of these names keeps its row for a
 * context holding ANY one of the listed keys (`McpRowRedactionRule.keyOf`).
 *
 * Each mirrors the predicate its domain's own read surface uses, and
 * `tests/unit/mcp-activity-entity-domain.test.ts` checks both against
 * those predicates over every combination of their inputs.
 */
export const ACTIVITY_KEY_SETS = {
    /** `mayReadAgentInventory` — the inventory view key, or the register key. */
    agentInventory: ['admin.agent_registry_view', 'admin.agent_registry'],
    /** `mayReadAgentActivity` — runs and proposals: `admin.view`, or the view key. */
    agentActivity: ['admin.view', 'admin.agent_registry_view'],
} as const satisfies Record<string, readonly PermissionKey[]>;

type ActivityKeySetName = keyof typeof ACTIVITY_KEY_SETS;

/** What a recent-activity row requires: one key, or any one of several. */
export type ActivityRowKey = PermissionKey | readonly PermissionKey[];

/**
 * `AuditLog.entity` → the permission key needed to see that row. A group is
 * named by a key, or by an `ACTIVITY_KEY_SETS` name when its domain's read is
 * "any one of" several keys.
 *
 * The recent-activity feed is one array carrying every domain, so a section-level
 * rule cannot express it: it has to be filtered per row. An entity NOT listed
 * here requires `UNLISTED_ACTIVITY_KEY` (`admin.view`): memberships, settings
 * and housekeeping are the admin console's, and a model nobody has classified
 * is not shown to everybody by default.
 *
 * This list is the whole of each governed domain, not its root model, so that
 * each row asks its own domain's key. The Prisma audit extension
 * (`src/lib/prisma.ts`) writes the MODEL name as `entity` for every write in a
 * tenant context, so a `RiskTreatmentPlan`, `TaskComment` or `ControlTestRun`
 * row — with its `after` state in `detailsJson` — is as much the risk, task or
 * control domain as the root is. Until #5371 only the roots were listed, and
 * every child model's rows passed unredacted to a principal forbidden the
 * domain. So each group below is every model of its domain (by name prefix and
 * by the domain's schema file), plus the non-model spellings `logEvent`
 * callers write for it (`RISK_TREATMENT_PLAN`, `TREATMENT_MILESTONE`,
 * `TEST_RUN`, `File`, ...).
 *
 * Lookup is by `normaliseActivityEntity` — case- and underscore-insensitive —
 * so `RiskTreatmentPlan`, `RISK_TREATMENT_PLAN` and `risk` all resolve here
 * and one entry covers every spelling.
 *
 * `tests/unit/mcp-activity-entity-domain.test.ts` derives the population from
 * the schema: a model added to a governed domain fails CI until it is listed
 * here or in `ACTIVITY_ENTITY_UNGOVERNED` with a reason.
 */
export const ACTIVITY_DOMAIN_ENTITIES = {
    'risks.view': [
        'Risk', 'RiskAppetiteBreach', 'RiskAppetiteConfig', 'RiskControl', 'RiskCorrelation',
        'RiskHierarchyLink', 'RiskHierarchyNode', 'RiskKeySequence', 'RiskMatrixConfig',
        'RiskScenario', 'RiskScoreEvent', 'RiskSimulationRun', 'RiskSnapshot',
        'RiskSuggestionItem', 'RiskSuggestionSession', 'RiskTemplate', 'RiskTreatmentPlan',
        'KeyRiskIndicator', 'KriReading', 'LossEvent', 'PortfolioSnapshot', 'TreatmentMilestone',
        // `logEvent` spelling of a risk treatment plan (deadline / calendar rows).
        'TreatmentPlan',
    ],
    'reports.view': ['ReportTemplate', 'ReportRun', 'ReportSchedule'],
    'controls.view': [
        'Control', 'ControlAsset', 'ControlContributor', 'ControlEvidenceLink', 'ControlException',
        'ControlKeySequence', 'ControlRequirementLink', 'ControlTemplate',
        'ControlTemplateRequirementLink', 'ControlTemplateTask', 'ControlTestEvidenceLink',
        'ControlTestPlan', 'ControlTestRun', 'ControlTestStep',
        // `logEvent` spellings of a control test plan / run.
        'TestPlan', 'TestRun',
    ],
    'evidence.view': [
        'Evidence', 'EvidenceAssetLink', 'EvidenceControlLink', 'EvidenceReview', 'StoredUpload', 'ArchiveImport',
        'EvidenceRiskLink', 'EvidenceTag', 'FileRecord',
        // The entity of a file download recorded by storage key. Nothing writes it
        // any more, and the trail keeps the rows that did.
        'File',
    ],
    'policies.view': [
        'Policy', 'PolicyAcknowledgement', 'PolicyAcknowledgementAssignment', 'PolicyApproval',
        'PolicyControlLink', 'PolicyEvidenceItem', 'PolicyTemplate', 'PolicyVersion',
    ],
    'tasks.view': ['Task', 'TaskComment', 'TaskKeySequence', 'TaskLink', 'TaskReminder', 'TaskWatcher', 'Issue'],
    'audits.view': [
        'Audit', 'AuditChecklistItem', 'AuditCycle', 'AuditPack', 'AuditPackItem',
        'AuditPackShare', 'AuditPackShareComment', 'AuditWorkpaper', 'AuditWorkpaperFinding',
        'AuditWorkpaperNarrative', 'AuditWorkpaperSampleReview', 'ReadinessSnapshot',
        // The retired auditor list (#6045; tables dropped in #6046). No model
        // and no writer remain, but its rows stay in the immutable trail, and
        // an unlisted entity asks `admin.view` instead of this key. See
        // `ACTIVITY_RETIRED_ENTITIES`.
        'AuditorAccount', 'AuditorPackAccess',
        // `logEvent` spelling of a readiness report.
        'ReadinessReport',
        // Evidence requests (#6038): a request, its two sides, its evidence
        // links, its numbering, what the client added to it (3b) and the
        // firm's notes on it (4Ue), its template files (4Uf), its tags (4Uh),
        // a person's bell for it (4Uk) and its links to related requests
        // (4Uo). A row names the entity, id and action only.
        'AuditEvidenceRequest', 'AuditEvidenceRequestRequester', 'AuditEvidenceRequestRequestee',
        'AuditEvidenceRequestEvidence', 'AuditEvidenceRequestSequence', 'AuditEvidenceRequestClientItem',
        'AuditEvidenceRequestNote', 'AuditEvidenceRequestTemplate', 'AuditEvidenceRequestTag',
        'AuditEvidenceRequestBell', 'AuditEvidenceRequestRelation',
        // Client data imported for an audit (Infleqt Audit 6a). Its lines, its
        // summaries and saved mappings are never audited; a dataset's rows carry counts.
        'AuditDataset', 'AuditDatasetStockRow', 'AuditDatasetMovementRow', 'AuditDatasetSalesRow',
        'AuditDatasetCostRow', 'AuditDatasetPriceRow', 'AuditDatasetRefusal', 'AuditDatasetMapping',
        'AuditDatasetItem', 'AuditDatasetItemMonth', 'AuditDatasetGroupMonth',
        // The inventory work on them (7a): a row carries ids, counts and whether the list agrees.
        'AuditInventoryLedgerBalance', 'AuditInventoryLedgerBalanceList',
        // And the test counts (7b): ids, codes and how many.
        'AuditInventoryCount', 'AuditInventoryCountPlace', 'AuditInventoryCountLine', 'AuditInventoryCountEntry',
        'AuditInventoryDecision', 'AuditInventorySignOff', 'AuditInventoryEvidence',
        // And the calculations over a whole list (7c): ids and how many were found.
        'AuditInventoryRun', 'AuditInventoryRunSource', 'AuditInventoryResult',
        // And the cut-off tests (7e): ids, the way and the outcome, never a document's number.
        'AuditInventoryCutoffTest', 'AuditInventoryCutoffCheck',
        // And what an exception was raised as (7f): ids only.
        'AuditInventoryExceptionLink',
        // The firm's own request fields and their values (4Ug). They are the
        // organization's rows and are audited in the org trail, so a tenant
        // row naming one is not expected; were one written, it is the audit
        // register's.
        'AuditFirmRequestField', 'AuditFirmRequestFieldValue',
        // External auditor grants (#6042): what an outside auditor may read.
        // A row names the entity, id and action only.
        'ExternalAuditorGrant', 'ExternalAuditorGrantArea', 'ExternalAuditorGrantCycle',
        'ExternalAuditorGrantTemplate',
    ],
    // The findings register's own key (#4574), as `STATS_BY_DOMAIN` counts
    // `openFindings` under it (#5384). `AuditWorkpaperFinding` stays above: it
    // is the workpaper's link row, read with the workpaper.
    'findings.view': ['Finding', 'FindingAsset', 'FindingEvidence', 'FindingRisk'],
    // Access-review campaigns (#5384). Every built-in role holds the key. The
    // campaign, its member decisions and its connected decisions are SHARED by
    // member, connected, legacy and AGENT scopes, and an audit row does not
    // reliably say which (an update's `detailsJson` carries the changed fields
    // only), so they stay here. The models that exist only for AGENT campaigns
    // are register data and sit under `agentInventory` below.
    'access_reviews.view': ['AccessReview', 'AccessReviewDecision', 'AccessReviewConnectedDecision'],
    'vendors.view': [
        'Vendor', 'VendorAnswerProposal', 'VendorAssessment', 'VendorAssessmentAnswer',
        'VendorAssessmentTemplate', 'VendorAssessmentTemplateQuestion',
        'VendorAssessmentTemplateSection', 'VendorClientControl', 'VendorContact', 'VendorDocExtraction',
        'VendorDocument', 'VendorEvidenceBundle', 'VendorEvidenceBundleItem', 'VendorLink',
        'VendorMonitor', 'VendorPostureEvent', 'VendorRelationship',
        'QuestionnaireTemplate', 'QuestionnaireQuestion',
    ],
    'assets.view': [
        'Asset', 'AssetKeySequence', 'AssetRiskLink', 'AssetVulnerability',
        'ScannerRun', 'ScannerFinding',
    ],
    'incidents.view': [
        'Incident', 'IncidentEvidence', 'IncidentNotification', 'IncidentTimelineEntry',
    ],
    'personnel.view': [
        'Employee', 'TrainingCourse', 'TrainingAssignment', 'BackgroundCheck', 'Device',
        'PreHire', 'ConnectedIdentityAccount', 'IdentityAccountLink',
    ],
    // A journal row names a change made to one of a customer's people's
    // directory accounts, and its only read surface is OWNER-only
    // (`admin/identity-write-journal`). The feed mirrors that gate. Its twin
    // for writes to a customer's third-party systems, and the prior-state
    // pairing that feeds it, sit beside it on the same key as their policy
    // surfaces (`admin/external-write-policy`, `admin/external-prior-state-read`).
    // The record of what Inflect deleted, or could not, in a customer's own
    // Anthropic workspace on a purge, a connection removal or a DSAR erasure
    // (Step 5c) sits with them: it is the same kind of record, of a change
    // made in a customer's system.
    'admin.tenant_lifecycle': ['IdentityWriteJournal', 'ExternalWriteJournal', 'ExternalToolPriorStateRead', 'ManagedAgentsCleanup'],

    // ── The agent register (#5384) ──────────────────────────────────────
    //
    // Every model of `agentic.prisma`, the agent's action receipts, and the
    // AGENT-campaign-only access-review models. The default is the inventory
    // read (`mayReadAgentInventory`), which OWNER, ADMIN, AI_ADMIN and AUDITOR
    // hold and READER and EDITOR do not; a model whose own read surface is a
    // different gate takes that gate instead.
    agentInventory: [
        'RegisteredAgent', 'RegisteredAgentTool',
        'AgentAssessmentDomain', 'AgentAssessmentQuestion', 'AgentRiskAssessment',
        'AgentRiskAssessmentAnswer',
        'AgentPolicyCard', 'AgentPolicyCardVersion', 'AgentProfile', 'AgentProfileVersion',
        'AgentProfileProvision', 'AgentProfileFlowLayout',
        // An agent's memories (agent memory, Step 1): listed under the
        // inventory read (`listAgentMemories`), the same rule.
        'AgentMemory',
        'McpToolManifestPin', 'ExternalToolParameterSet', 'ExternalToolParameterSetApproval',
        'AgentKillSwitch', 'PlatformAgentKillSwitch', 'AgentKillSwitchDrill',
        'AgentBehaviourWindow', 'AgentCircuitBreaker', 'AgentBehaviourBaseline',
        'AgentBehaviourAnomaly', 'AgenticEvidenceArtefact', 'AgentActionReceipt',
        'AgentHarnessScannerKey', 'AgentHarnessScan', 'AgentHarnessScanItem',
        'AgentHarnessAcceptance', 'AgentHarnessEstate', 'AgentHarnessEstateSource',
        'DiscoveredAgent', 'DiscoveredAgentAttribution', 'AgentServicePrincipalConfirmation',
        // The agent's Entra agent identity (Agent 365, #6337): read on the
        // agent page under the register key, beside the principal link.
        'AgentEntraIdentity',
        // The Agent 365 telemetry outbox (#6338): one row per finished run of an
        // agent registered with Agent 365, read on the agent register.
        'Agent365TelemetryExport',
        // A member's staged Work IQ sign-in for one run (#6340, Step 5a): kept
        // beside the agent identity it is exchanged through, the same rule.
        'Agent365WorkIqToken',
        // A Work IQ tool list a reviewer read to pin from (#6340, Step 5b2):
        // read on the External tools page under the register key.
        'Agent365WorkIqToolCatalogue',
        // A Teams or Outlook message to an agent identity, and its reply
        // (#6341, Step 6): rows about the agent's conversations, the same rule.
        'Agent365Message', 'Agent365MessageReply',
        // A module's request for an agent's run (Islestone module 6.3c): ids and
        // times beside the run, the same rule.
        'ModuleAgentRun',
        // The third-party application scans: read on the Integrations tab of
        // `/agents/reports`, under the same inventory rule as the harness scans.
        'ThirdPartyAppScan', 'DiscoveredThirdPartyApp', 'ThirdPartyAppScanItem',
        // The agent-surface rules scans: the Agent surface tab, the same rule.
        'AgentRuleScan', 'AgentRuleScanItem',
        // The probe runs and their two key registers (step 8a): the same rule.
        'AgentProberKey', 'ProbeApproverKey', 'ProbeRun', 'ProbeRunTarget', 'ProbeRunOutcome',
        'AgentOwnershipTransfer', 'AgentSpendingAuthority', 'AgentSigningDirectory', 'OpenShellSandboxLease',
        'PeerAgent', 'PeerAgentMessage', 'PeerAgentReplyDelivery', 'PeerAgentKillSwitch',
        'PeerAgentInboundCredential', 'PeerInvitation', 'TenantA2aSigningKey',
        // The workspace key's stored card signatures (post-quantum step 6, #6091).
        'TenantA2aCardSignature',
        'HostConsumer', 'HostConsumerMessage', 'HostConsumerKillSwitch',
        // A pinned peer's push subscriptions and their outbox (#6123).
        'A2aPushSubscription', 'A2aPushDelivery',
        // An AGENT campaign's packs, narrowings and second-human samples: every
        // read of them narrows to the campaign's reviewer or a register reader
        // (CLAUDE.md, "Agent recertification"). The reviewer half depends on
        // the campaign, which a row cannot tell; the register half is applied.
        'AccessReviewAgentPack', 'AccessReviewAgentNarrowing', 'AccessReviewDecisionSampleAudit',
        // Agent Pay 1.4 (#5333): their proposed spending withdrawals, read the same way.
        'AccessReviewAgentSpendingWithdrawal',
    ],
    // Runs and proposals are read by `mayReadAgentActivity` (`/agent-runs`,
    // `/agent-proposals`), not the inventory predicate.
    // A run's deferred tool calls (Step 2f) are read on the run page, under the same predicate,
    // and so are its code artefacts (agent code execution, Step 3; the run page shows them in Step 5).
    agentActivity: [
        'WorkflowRun', 'WorkflowStep', 'WorkflowRunDeferral', 'WorkflowRunCheckpoint', 'AgentRunCodeArtefact',
        'AgentProposal', 'AgentProposalApproval',
    ],
    // The retrospective sample audits of approved proposals: their only read
    // surface is `/agent-proposals/sample-audits`, on the register key alone.
    //
    // Tenant skills are read under either skill key, and those two keys are
    // ADMIN-API-only by decision: no machine surface may name them
    // (`tests/guardrails/admin-membership-only-keys-are-dead-elsewhere.test.ts`),
    // and this rule runs inside a tool call. The register key stands in — every
    // built-in role holding a skill key (OWNER, ADMIN, AI_ADMIN) holds it, and
    // AUDITOR, which holds neither skill key, does not.
    'admin.agent_registry': ['AgentProposalSampleAudit', 'TenantSkill', 'TenantSkillVersion'],
    // A module's paused skill (Islestone module, H7): read on Admin, AI features, on that page's own key.
    'admin.view': ['ModuleSkillPause'],
} satisfies Partial<Record<PermissionKey | ActivityKeySetName, readonly string[]>>;

/**
 * Entities listed above whose model no longer exists and that no code writes
 * any more, each with the reason it is still listed. The audit trail is
 * immutable, so their rows stay in the activity feed, and an entity missing
 * from the lists above asks `admin.view`; keeping the name keeps those rows
 * behind their own domain's key. The "no stale entries" check in
 * `tests/unit/mcp-activity-entity-domain.test.ts` accepts these names, and
 * only while they are NOT a current model.
 */
export const ACTIVITY_RETIRED_ENTITIES: Readonly<Record<string, string>> = {
    AuditorAccount:
        'The retired auditor list (#6045); its table was dropped in #6046. Its '
        + 'AUDITOR_* rows remain in the trail and stay behind audits.view.',
    AuditorPackAccess:
        'The retired auditor list\'s pack grants (#6045); dropped in #6046. Its '
        + 'rows remain in the trail and stay behind audits.view.',
};

/**
 * Models of a governed domain's schema file, or named like one, that are
 * deliberately NOT mapped above, and whose rows stay in the feed for everybody
 * who gets the feed, each with the reason. An entry here is a decision; a model that is in neither list
 * fails `tests/unit/mcp-activity-entity-domain.test.ts`.
 */
export const ACTIVITY_ENTITY_UNGOVERNED: Readonly<Record<string, string>> = {
    AuditLog:
        'The audit trail itself, not an audit engagement. The extension never writes it '
        + '(EXCLUDED_MODELS), and the feed it would describe is already gated on canAudit.',
    AuditOutbox:
        'Audit-trail delivery plumbing, not an audit engagement; it carries no domain content.',
    Cve:
        'The global NVD catalogue: public CVE data with no tenant, not a tenant asset.',
    BusinessImpactAnalysis:
        'Business continuity has no view key by decision (`continuity` in permissions.ts: '
        + 'every member reads it), so there is no key to require.',
    BiaDependency:
        'A BusinessImpactAnalysis child; continuity has no view key (see BusinessImpactAnalysis).',
};

/** `RISK_TREATMENT_PLAN`, `RiskTreatmentPlan`, `risktreatmentplan` → one key. */
export function normaliseActivityEntity(entity: string): string {
    return entity.replace(/[_\s-]/g, '').toLowerCase();
}

const isKeySetName = (group: string): group is ActivityKeySetName =>
    Object.prototype.hasOwnProperty.call(ACTIVITY_KEY_SETS, group);

const ACTIVITY_ENTITY_DOMAIN: ReadonlyMap<string, ActivityRowKey> = new Map(
    (Object.entries(ACTIVITY_DOMAIN_ENTITIES) as Array<[PermissionKey | ActivityKeySetName, readonly string[]]>)
        .flatMap(([group, entities]) => {
            const key: ActivityRowKey = isKeySetName(group) ? ACTIVITY_KEY_SETS[group] : group;
            return entities.map((e) => [normaliseActivityEntity(e), key] as const);
        }),
);

/** What a row about an entity nobody has classified requires. */
export const UNLISTED_ACTIVITY_KEY = 'admin.view' satisfies PermissionKey;

/**
 * Entities of the granted modules (CRM, ERP, PM), whose rows this feed shows to
 * NOBODY.
 *
 * A module record can be one person's alone (a private CRM account, a private
 * PM project), and its audit row carries the record's state in `detailsJson`
 * without saying whose it is. Whether the reader may see that record is the
 * module's own rule, and this file may not read a module's tables to ask. So a
 * module key would admit too much, and the row is left out. The module's own
 * tools and pages are where its records are read, under its own rule.
 *
 * CRM and ERP models are named for their module; PM's, and ERP's fixed asset
 * register, are listed.
 * `tests/unit/mcp-activity-entity-domain.test.ts` holds every model of a
 * module's schema files to this rule.
 */
const MODULE_ENTITY_PREFIXES = ['crm', 'erp'] as const;
export const MODULE_ACTIVITY_ENTITIES: readonly string[] = [
    'Team', 'WorkflowState', 'Project', 'ProjectMember', 'ProjectKeyPrefix', 'ProjectKeySequence', 'WorkItemType',
    'WorkItem', 'WorkItemKeyAlias', 'WorkItemRelation', 'Label', 'WorkItemLabel', 'PmComment',
    'WorkItemWatcher', 'WorkItemLink', 'CycleSchedule', 'Cycle', 'WorkItemTransition', 'CustomField',
    'CustomFieldOption', 'CustomFieldValue', 'SavedView', 'Milestone', 'WorkItemTemplate',
    'WorkItemTemplateLabel', 'ProjectTemplate', 'WorkItemRecurrence', 'WorkItemTypeField', 'ProjectIntake',
    'IntakeNotifyMember', 'IntakeForm', 'IntakeRequest', 'WorkingCalendar', 'WorkingCalendarHoliday',
    'Dashboard', 'DashboardWidget', 'DelegateSession', 'DelegateEntry', 'ApiKeyProjectLimit', 'ApiIdempotentRequest', 'PmAutomationRule',
    'AutomationEvent', 'PmAutomationExecution', 'AutomationCreatedWorkItem', 'AutomationReviewStepAddition', 'PmProposalResult',
    'PmPlanResult', 'PmPlanResultRecord', 'StatusReportDefinition', 'StatusReport', 'StatusReportSend', 'WorkspaceExport',
    'TenantAutomationSettings', 'TenantAutomationUsage', 'TenantCalendarSettings', 'CalendarConnection',
    'CalendarSyncedEvent', 'ChatConnection', 'ChatIdentity', 'ChatChannel', 'Checklist', 'ChecklistVersion',
    'ChecklistSection', 'ChecklistCheck', 'ChecklistRecord', 'CheckResult', 'ChecklistSignOff',
    'EmailCommentAddress', 'InboundCommentEmail', 'TenantElectricalDesignSettings', 'ElectricalEquipment',
    'StoredFile', 'Attachment', 'AttachmentSearchVector', 'FileUpload', 'TenantFileUsage',
    'TenantFileSettings', 'StoredFileRemoval', 'Goal', 'Initiative', 'ImportSource', 'WorkImport',
    'ImportStagedEntity', 'ImportedEntity', 'ImportPersonMatch', 'ImportedChange', 'IntakeFollowUp',
    'IntakeBlockedSender', 'IntakeInboundEmail', 'PmNotificationPreference', 'RecipientList',
    'RecipientListMember', 'Page', 'PageContent', 'PageVersion', 'PageWatcher', 'PageItemMention',
    'PageSearchVector', 'KnowledgeSource', 'WorkItemReviewRound', 'WorkItemReviewStep', 'WorkItemReviewStepList',
    'WorkItemReviewer', 'WorkItemTypeReviewStep', 'WorkItemTypeReviewStepReviewer', 'TimeEntry',
    'Timesheet', 'TenantTimeSettings', 'BillableRate', 'Webhook', 'WebhookDelivery',
    'WebhookDeliveryAttempt', 'Mention', 'SearchVector', 'TenantWorkloadSettings', 'MemberCapacity',
    'TimeOff', 'FirstStepsEnd', 'PublicLink', 'TenantPublicLinkSettings', 'TenantGuestSettings', 'ProjectGuestInvite',
    'Firm', 'FirmMember',
    // ERP's fixed asset register, the one part of ERP not named for it.
    'FixedAsset', 'FixedAssetComponent', 'FixedAssetSchedule', 'FixedAssetAllocation', 'FixedAssetEvent',
    // Platform rows that carry a module's event, or what a rule matched, whole.
    'ModuleOutboxEvent', 'AutomationExecution',
];
const MODULE_ENTITY_NAMES: ReadonlySet<string> = new Set(MODULE_ACTIVITY_ENTITIES.map(normaliseActivityEntity));

const isModuleEntity = (normalised: string): boolean =>
    MODULE_ENTITY_NAMES.has(normalised) || MODULE_ENTITY_PREFIXES.some((p) => normalised.startsWith(p));

/** Held by nobody: `applyRowRedaction` drops the row (`McpRowRedactionRule.keyOf`). */
const NOBODY: readonly PermissionKey[] = [];

const UNGOVERNED_NAMES: ReadonlySet<string> = new Set(
    Object.keys(ACTIVITY_ENTITY_UNGOVERNED).map(normaliseActivityEntity),
);

/**
 * What a recent-activity row of this `entity` requires: one key; an array
 * meaning any one of them, the empty one meaning nobody (a module's record);
 * or `null` (kept) for the entities `ACTIVITY_ENTITY_UNGOVERNED` gives a reason
 * for, and only those.
 */
export function activityEntityKey(entity: string): ActivityRowKey | null {
    const name = normaliseActivityEntity(entity);
    const key = ACTIVITY_ENTITY_DOMAIN.get(name);
    if (key !== undefined) return key;
    if (isModuleEntity(name)) return NOBODY;
    return UNGOVERNED_NAMES.has(name) ? null : UNLISTED_ACTIVITY_KEY;
}

/**
 * Does this row say it is about a module's record? Platform rows that can
 * belong to a module (a task, a proposal, a rule, a notification) name it in
 * `sourceModule` (`sourceModules` on an email), which the audit extension
 * carries in `after` / `diffJson` and `logEvent` callers write at the top level.
 */
function namesAModule(row: Record<string, unknown>): boolean {
    const says = (value: unknown): boolean => {
        if (value === null || typeof value !== 'object') return false;
        const { sourceModule, sourceModules } = value as { sourceModule?: unknown; sourceModules?: unknown };
        return Boolean(sourceModule) || (Array.isArray(sourceModules) && sourceModules.length > 0);
    };
    const details = row.detailsJson as Record<string, unknown> | null | undefined;
    const diff = row.diffJson as Record<string, unknown> | null | undefined;
    return [details, details?.after, details?.before, diff?.after, diff?.before].some(says);
}

export const TENANT_CONTEXT_ROW_REDACTION: readonly McpRowRedactionRule[] = [
    {
        path: 'recentActivity',
        keyOf: (row) => {
            const entity = (row as { entity?: unknown } | null)?.entity;
            if (typeof entity !== 'string') return UNLISTED_ACTIVITY_KEY;
            if (namesAModule(row as Record<string, unknown>)) return NOBODY;
            return activityEntityKey(entity);
        },
    },
];
