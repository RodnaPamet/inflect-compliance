/**
 * Structural index-coverage guardrail — the four-layer framework.
 *
 * ─── Why this file exists ───────────────────────────────────────────
 *
 * This REPLACES two ad-hoc tests (`list-query-indexes.test.ts` and
 * `task-list-query-indexes.test.ts`). Those tests pinned a hand-listed
 * set of composite indexes to specific migration files. They had two
 * structural weaknesses:
 *
 *   1. They were coupled to migration filenames. A schema cleanup that
 *      reshaped a migration could false-fail or false-pass.
 *   2. They covered ONLY the indexes a human remembered to list. A new
 *      tenant-scoped model, or a new foreign key, was invisible to
 *      them — the guardrail did not grow with the schema.
 *
 * This framework fixes both. It reads the LIVE schema (via the
 * structured parser in `tests/helpers/prisma-schema-models.ts`),
 * never a migration file, and it has two AUTOMATIC layers that derive
 * their coverage from the schema itself — every current AND future
 * tenant model / foreign key is checked with zero maintenance.
 *
 * ─── The four layers ────────────────────────────────────────────────
 *
 *   Layer A — tenant-scoped models must be tenant-indexed.   [AUTO]
 *     Every model with a `tenantId` scalar field must have `tenantId`
 *     as the FIRST element of some `@@index` / `@@unique` / `@@id`.
 *     Postgres uses the leftmost prefix of a composite index, so a
 *     tenantId-leading index makes every per-tenant query efficient.
 *
 *   Layer B — foreign-key scalar fields must be indexed.     [AUTO]
 *     Every scalar FK column (the `fields: [...]` side of a
 *     `@relation`) must LEAD some index/uniqueness construct, so the
 *     reverse lookup ("rows pointing at parent X") is not a seq scan.
 *     `tenantId` is skipped here — Layer A owns it.
 *
 *   Layer C — curated composite-index registry.            [CURATED]
 *     A reviewed list of multi-column indexes that back specific list
 *     filter + sort shapes. Each entry is asserted to exist EXACTLY
 *     (order-sensitive) in the live schema. This is the home for the
 *     indexes the two retired tests guarded.
 *
 *   Layer C-completeness — the forcing function.            [AUTO]
 *     Scans `src/app-layer` for `.findMany(` calls, maps the accessor
 *     to a model, and asserts every tenant-scoped model that is
 *     `findMany`'d somewhere is EITHER in the Layer C registry OR in
 *     an explicit "tenant-index is sufficient" map. A NEW list query
 *     on a NEW model that is in neither map fails the test — the
 *     author is forced to triage that model's indexes.
 *
 * ─── How the baselines ratchet ──────────────────────────────────────
 *
 * Layers A and B carry exempt maps (`TENANT_INDEX_EXEMPT`,
 * `FK_INDEX_EXEMPT`). Every entry has a written reason. The exempt
 * maps encode TODAY's reality — they are a baseline, not a target.
 * The direction of travel is toward zero: when a real index lands for
 * an `R_TODO_INDEX` entry, that entry is deleted in the same diff.
 * A NEW violation that is not in the exempt map fails the test.
 *
 * ─── Registry integrity ─────────────────────────────────────────────
 *
 * Every model name mentioned in any map MUST resolve to a real parsed
 * model. A typo or a model rename trips the integrity test loudly,
 * rather than silently making an exemption a no-op.
 */
import {
    parseSchemaModels,
    leadingIndexedFields,
    type SchemaModel,
} from '../helpers/prisma-schema-models';
import * as fs from 'fs';
import * as path from 'path';

const REPO_ROOT = path.resolve(__dirname, '../..');
const APP_LAYER_DIR = path.join(REPO_ROOT, 'src/app-layer');
/** Tenant-scoped queries also live here since the run-driver extraction. */
const AGENTIC_DRIVERS_DIR = path.join(REPO_ROOT, 'src/lib/agentic/drivers');

const MODELS = parseSchemaModels();
const MODEL_BY_NAME = new Map<string, SchemaModel>(
    MODELS.map((m) => [m.name, m]),
);

// ─────────────────────────────────────────────────────────────────────
// LAYER A — tenant-scoped models must be tenant-indexed.
// ─────────────────────────────────────────────────────────────────────
//
// Every model with a `tenantId` scalar field must have `tenantId` as a
// LEADING indexed column. `leadingIndexedFields()` (the shared parser
// helper) recognises ALL the ways that happens:
//   - `tenantId` is the first element of an `@@index` / `@@unique` /
//     `@@id`, OR
//   - `tenantId` itself carries a field-level `@id` / `@unique` (a
//     singleton config row that is 1:1 with its tenant — e.g.
//     BillingAccount, TenantSecuritySettings, TaskKeySequence).
// All of those create a tenantId-leading index Postgres uses for every
// per-tenant query.
//
// This map is the escape hatch for a GENUINE exception — a tenant
// model that deliberately has no tenant-leading index. It is empty:
// every tenant-scoped model today is correctly tenant-indexed. A new
// entry here is a real design decision and must carry a written reason
// (a missing index is a bug — add `@@index([tenantId, ...])` instead).

const TENANT_INDEX_EXEMPT: Record<string, string> = {};

// ─────────────────────────────────────────────────────────────────────
// LAYER B — foreign-key scalar fields must be adequately indexed.
// ─────────────────────────────────────────────────────────────────────
//
// `fkAdequatelyIndexed()` (see the helper above) treats a FK as
// covered if EITHER it LEADS an index/uniqueness construct, OR — on a
// tenant-scoped model — it is the second column of a
// `[tenantId, fk, ...]` composite. The schema's deliberate convention
// is the latter: every repository query carries `tenantId`, so a
// `[tenantId, fk]` composite serves the universal
// `WHERE tenantId = ? AND fk = ?` reverse lookup. Layer B does NOT
// flag those — flagging a correctly-indexed FK would be a guardrail
// that cries wolf.
//
// The baseline below records the FKs that are genuinely NOT indexed
// (neither leading, nor in a tenant composite). Every entry is honest,
// one of five reason classes:
//
//   R_ACTOR        — audit-trail actor FK (createdBy / approvedBy /
//                    deletedBy / …). Never list-queried "by actor";
//                    the rare admin lookup tolerates a seq scan.
//   R_LIBRARY_TABLE— low-cardinality template / framework library
//                    table; children fetched via the parent include.
//   R_ONE_TO_ONE   — 1:1 pointer; the FK is never reverse-queried.
//   R_REVERSE_RARE — reverse lookup exists but is low-frequency;
//                    a sequential scan is acceptable for now.
//   R_CHILD_VIA_PARENT — child rows always loaded via a parent
//                    include, never by a bare FK scan.
//
// Ratchet direction: toward zero. An exemption is deleted the moment
// the FK gets a real index — the "no stale entries" test enforces it.
// (The 8 genuine index gaps this layer first surfaced were closed by
// migration 20260521120000_perf_fk_reverse_lookup_indexes.)

const R_ACTOR =
    'audit-trail actor FK (who created / changed / approved the row) — never list-queried in the "by actor" direction; the rare admin lookup tolerates a sequential scan. Ratchet target: index only if an actor-scoped list view ships.';
const R_LIBRARY_TABLE =
    'low-cardinality template / framework library table — child rows are always fetched via the parent include, not a bare FK scan; a sequential scan is acceptable.';
const R_ONE_TO_ONE =
    '1:1 pointer column — the FK is never reverse-queried (there is no "rows for parent X" list view for this relation).';
const R_REVERSE_RARE =
    'reverse lookup exists but is a low-frequency admin / background query — a sequential scan is acceptable today. Ratchet target: add an index if the reverse direction becomes a hot UI path.';
const R_CHILD_VIA_PARENT =
    'child rows are always loaded through the parent record\'s include (the parent FK is already indexed), never by a bare scan on this FK.';

const R_PRIMARY_KEY =
    'the primary key is (tenantId, pageId, …), so the page\'s own rows and its cascade read its leading columns; the check above reads @@index and @@unique only.';

const FK_INDEX_EXEMPT: Record<string, string> = {
    // The PM module's page references (Islestone module A26a).
    'PageWatcher.pageId': R_PRIMARY_KEY,
    'PageItemMention.pageId': R_PRIMARY_KEY,
    // The imports of one connected source (Islestone module A39d): asked only whether one is in progress, of the workspace's few imports.
    'WorkImport.importSourceId':
        "repositories/pm/ImportRepository.ts asks only whether an import of a source is checking, importing or undoing, and at most one import of a workspace is (WorkImport_one_in_progress); a source's row is never deleted but with its workspace.",
    'AuditLog.userId': R_ACTOR,
    'OrgAuditLog.actorUserId': R_ACTOR,
    'OrgAuditLog.targetUserId': R_ACTOR,
    'AuditCycle.createdByUserId': R_ACTOR,
    'AuditPack.frozenByUserId': R_ACTOR,
    'AuditPackShare.createdByUserId': R_ACTOR,
    'OrgInvite.invitedById': R_ACTOR,
    'TenantApiKey.createdById': R_ACTOR,
    'TenantDeviceToken.createdById': R_ACTOR,
    'TenantMembership.invitedByUserId': R_ACTOR,
    // Accountable staff member on a DSAR. The register is queried by status +
    // by the subject, never "every DSAR handled by admin X" — and the table is
    // small by nature (one row per rights request). No tenantId exists on this
    // model, so the [tenantId, fk] composite escape is unavailable regardless.
    'DataSubjectRequest.handledById': R_ACTOR,
    'AccessReview.createdByUserId': R_ACTOR,
    'AccessReview.closedByUserId': R_ACTOR,
    'AccessReview.deletedByUserId': R_ACTOR,
    'AccessReviewDecision.decidedByUserId': R_ACTOR,
    'AccessReviewDecision.executedByUserId': R_ACTOR,
    'AccessReviewConnectedDecision.decidedByUserId': R_ACTOR,
    'AccessReviewConnectedDecision.connectedAccountId': R_REVERSE_RARE,
    'Account.userId': R_ACTOR,
    'AuthSession.userId': R_ACTOR,
    'TenantInvite.invitedById': R_ACTOR,
    'ReminderHistory.evidenceId': R_REVERSE_RARE,
    'IntegrationExecution.connectionId': R_REVERSE_RARE,
    'Task.createdByUserId': R_ACTOR,
    'Task.reviewerUserId': R_ACTOR,
    'TaskComment.createdByUserId': R_ACTOR,
    'Comment.authorUserId': R_ACTOR,
    'TaskWatcher.userId': R_ACTOR,
    'Asset.ownerUserId': R_ACTOR,
    'RiskSuggestionSession.createdByUserId': R_ACTOR,
    'VendorDocExtraction.createdByUserId': R_ACTOR,
    'RiskSuggestionItem.assetId': R_ONE_TO_ONE,
    'Control.applicabilityDecidedByUserId': R_ACTOR,
    'Control.createdByUserId': R_ACTOR,
    'RiskControl.createdByUserId': R_ACTOR,
    'ControlAsset.createdByUserId': R_ACTOR,
    'AssetRiskLink.createdByUserId': R_ACTOR,
    'FindingAsset.createdByUserId': R_ACTOR,
    'AuditPackShareComment.resolvedByUserId': R_ACTOR,
    'ControlContributor.userId': R_ACTOR,
    'ControlEvidenceLink.createdByUserId': R_ACTOR,
    'EvidenceControlLink.createdByUserId': R_ACTOR,
    // Same shape as the control join above — an actor stamp, never a
    // query dimension (nothing lists links "created by user X").
    'EvidenceRiskLink.createdByUserId': R_ACTOR,
    'EvidenceAssetLink.createdByUserId': R_ACTOR,
    'ControlTemplateRequirementLink.requirementId': R_LIBRARY_TABLE,
    'Evidence.fileRecordId': R_ONE_TO_ONE,
    'FileRecord.uploadedByUserId': R_ACTOR,
    'EvidenceReview.reviewerId': R_ACTOR,
    'Policy.ownerUserId': R_ACTOR,
    'PolicyVersion.createdById': R_ACTOR,
    'PolicyApproval.approvedByUserId': R_ACTOR,
    'PolicyApproval.requestedByUserId': R_ACTOR,
    'PolicyAcknowledgement.userId': R_ACTOR,
    'FrameworkPack.frameworkId': R_LIBRARY_TABLE,
    'PackTemplateLink.templateId': R_LIBRARY_TABLE,
    'FrameworkMapping.toControlId': R_REVERSE_RARE,
    'FrameworkMapping.toRequirementId': R_REVERSE_RARE,
    'ControlTestPlan.createdByUserId': R_ACTOR,
    'ControlTestPlan.ownerUserId': R_ACTOR,
    'ControlTestRun.createdByUserId': R_ACTOR,
    'ControlTestRun.executedByUserId': R_ACTOR,
    'ControlTestEvidenceLink.createdByUserId': R_ACTOR,
    'ControlTestEvidenceLink.evidenceId': R_REVERSE_RARE,
    'ControlException.compensatingControlId': R_ONE_TO_ONE,
    'ControlException.createdByUserId': R_ACTOR,
    'ControlException.riskAcceptedByUserId': R_ACTOR,
    'ControlException.approvedByUserId': R_ACTOR,
    'ControlException.rejectedByUserId': R_ACTOR,
    'ControlException.deletedByUserId': R_ACTOR,
    'RiskTreatmentPlan.createdByUserId': R_ACTOR,
    'RiskTreatmentPlan.completedByUserId': R_ACTOR,
    'RiskTreatmentPlan.deletedByUserId': R_ACTOR,
    'TreatmentMilestone.completedByUserId': R_ACTOR,
    'ProcessMap.createdByUserId': R_ACTOR,
    'ProcessMap.deletedByUserId': R_ACTOR,
    'ProcessMapSnapshot.createdByUserId': R_ACTOR,
    'Vendor.ownerUserId': R_ACTOR,
    'VendorDocument.uploadedByUserId': R_ACTOR,
    'VendorAssessmentTemplate.createdByUserId': R_ACTOR,
    'VendorAssessment.decidedByUserId': R_ACTOR,
    'VendorAssessment.requestedByUserId': R_ACTOR,
    'VendorAssessment.sentByUserId': R_ACTOR,
    'VendorAssessment.reviewedByUserId': R_ACTOR,
    'VendorAssessment.closedByUserId': R_ACTOR,
    'VendorAssessment.templateId': R_LIBRARY_TABLE,
    'VendorAssessment.templateVersionId': R_ONE_TO_ONE,
    'VendorAssessmentAnswer.questionId': R_CHILD_VIA_PARENT,
    'VendorAssessmentAnswer.evidenceId': R_ONE_TO_ONE,
    'VendorEvidenceBundle.createdByUserId': R_ACTOR,
};

// ─────────────────────────────────────────────────────────────────────
// LAYER C — curated composite-index registry.
// ─────────────────────────────────────────────────────────────────────
//
// Multi-column indexes that back specific list-page filter + sort
// shapes. Every entry is asserted to exist EXACTLY (order-sensitive)
// in the live schema.
//
// This is the MERGE of the two retired tests
// (`list-query-indexes.test.ts` + `task-list-query-indexes.test.ts`).
// Their exact fields + justifications are preserved verbatim. Unlike
// the retired tests, this checks the LIVE schema only — it is
// decoupled from migration filenames.
//
// Adding an index here: it must reflect a real filter/sort path in a
// list usecase. Removing one: do it only alongside removing the
// corresponding filter, and explain the replacement in the PR.

interface CompositeIndex {
    /** PascalCase model name. */
    model: string;
    /** Field list in declaration order — matches the @@index([...]) line. */
    fields: string[];
    /** The filter / sort path that justifies this index. */
    justification: string;
}

const LIST_QUERY_INDEXES: readonly CompositeIndex[] = [
    // ── Coverage on two dates: the record the database keeps ────────
    {
        model: 'CoverageHistoryEvent',
        fields: ['tenantId', 'subject', 'requirementId', 'controlId', 'id'],
        justification:
            'repositories/CoverageHistoryRepository.ts::requirementLinks reads the links of one framework\'s requirements (equality on tenantId and subject, requirementId = ANY, DISTINCT ON requirementId, controlId by id desc). Raw SQL, so no findMany asks for it here.',
    },
    {
        model: 'CoverageHistoryEvent',
        fields: ['tenantId', 'subject', 'controlId', 'requirementId', 'evidenceId', 'id'],
        justification:
            'repositories/CoverageHistoryRepository.ts::controls, ::evidenceLinks and ::evidence read given controls or evidence items the same way; the baseline asks it whether a subject has a row.',
    },
    // ── One person's saved chats with the assistant ─────────────────
    {
        model: 'AssistantChat',
        fields: ['tenantId', 'userId', 'lastTurnAt'],
        justification:
            'repositories/AssistantChatRepository.ts::list reads one person\'s chats (equality on tenantId and userId, ORDER BY lastTurnAt desc, id with a keyset cursor, take 31).',
    },
    {
        model: 'AssistantChatTurn',
        fields: ['tenantId', 'userId', 'createdAt'],
        justification:
            'repositories/AssistantChatRepository.ts::wordsBefore reads one person\'s turns for a search (the same equality, ORDER BY createdAt desc, id with a keyset cursor, take 100); a chat\'s own turns by the unique [chatId, position].',
    },
    {
        model: 'AssistantMemory',
        fields: ['tenantId', 'userId', 'createdAt'],
        justification:
            'repositories/AssistantMemoryRepository.ts::list reads what the assistant remembers about one person with each of their questions (equality on tenantId and userId, ORDER BY createdAt, id, take 50).',
    },
    // ── A project's status reports (Islestone module 7.4b) ──────────
    {
        model: 'StatusReport',
        fields: ['tenantId', 'projectId', 'createdAt'],
        justification:
            "repositories/pm/StatusReportRepository.ts::page reads one project's reports (equality on tenantId and projectId, ORDER BY "
            + 'createdAt desc, id with a keyset cursor, take 26); the revisions around them, and for a page of definitions their last day and which has a draft that waits (7.4c), by the unique [definitionId, periodFrom, periodTo, revision].',
    },
    // ── The sending of the filed ones (Islestone module 7.4c) ───────
    {
        model: 'StatusReportSend',
        fields: ['tenantId', 'sentAt', 'createdAt'],
        justification:
            'repositories/pm/StatusReportRepository.ts::sendsOwed reads, every quarter of an hour, what is still owed (equality on tenantId, '
            + 'sentAt null, createdAt within a week, ORDER BY createdAt, take 100); one report\'s is read by the unique [reportId, tenantId].',
    },
    // ── The exports of a whole workspace (Islestone module 8.3a) ────
    {
        model: 'WorkspaceExport',
        fields: ['tenantId', 'requestedAt'],
        justification:
            "repositories/pm/WorkspaceExportRepository.ts::latest reads a workspace's last exports (equality on tenantId, ORDER BY requestedAt desc, "
            + 'id, take 10). One is made a day, so the job\'s reads of the forgotten, the overdue and the expired walk a workspace\'s few rows.',
    },
    // ── The PM module's intake requests (Islestone module A8a) ──────
    {
        model: 'IntakeRequest',
        fields: ['tenantId', 'status', 'createdAt'],
        justification:
            "repositories/pm/IntakeRepository.ts::listRequests pages the workspace's requests of a view (equality on tenantId, "
            + 'status IN the view\'s statuses, ORDER BY createdAt desc, id with a keyset cursor, take limit + 1).',
    },
    {
        model: 'IntakeRequest',
        fields: ['tenantId', 'projectId', 'status', 'createdAt'],
        justification: "IntakeRepository.listRequests of one project's requests (a project's Intake page), the same order.",
    },
    {
        model: 'IntakeRequest',
        fields: ['tenantId', 'channel', 'createdAt'],
        justification:
            "IntakeRepository.countChannelSince counts the workspace's public requests of the last 24 hours on every public submit "
            + '(equality on tenantId and channel, a range on createdAt): the workspace daily cap (A9b).',
    },
    {
        model: 'IntakeRequest',
        fields: ['tenantId', 'requesterAddressHash', 'createdAt'],
        justification:
            "IntakeRepository.addressConfirmedOnForm and confirmAddressOnForm find one address's requests on a form by its keyed hash (A9b).",
    },
    // ── The PM module's mentions (Islestone module A12d) ───────────
    {
        model: 'Mention',
        fields: ['tenantId', 'workItemId'],
        justification:
            "repositories/pm/MentionRepository.ts::listForSource reads whom an item's description, or one of its comments, mentions "
            + '(equality on tenantId and workItemId, then commentId); the item\'s cascade.',
    },
    {
        model: 'Mention',
        fields: ['tenantId', 'commentId'],
        justification: "MentionRepository.listForComments reads a page of comments' mentions in one query; the comment's cascade.",
    },
    {
        model: 'Mention',
        fields: ['tenantId', 'mentionedUserId', 'createdAt'],
        justification: "The membership's cascade (a removed member's mentions), and the Inbox's \"mentioned you\", newest first (A12f).",
    },
    {
        model: 'Mention',
        fields: ['tenantId', 'pageId'],
        justification: "MentionRepository.listForPage reads whom a page's body mentions (equality on tenantId and pageId); the page's cascade (A26a).",
    },
    {
        model: 'PageItemMention',
        fields: ['tenantId', 'workItemId'],
        justification: "PageItemMentionRepository.pagesNaming reads the pages that name one work item; the item's cascade (A26a).",
    },
    {
        model: 'PageWatcher',
        fields: ['tenantId', 'userId'],
        justification: "The membership's cascade: a removed member's page watches (A26a). A page's own watchers read by the primary key.",
    },
    {
        model: 'PageVersion',
        fields: ['tenantId', 'origin', 'createdAt'],
        justification: "PageVersionRepository.compactionCandidates reads a workspace's AUTOMATIC versions, some of them past a date, each night (A27a). A page's own list reads the unique key (tenantId, pageId, number).",
    },
    {
        model: 'SearchVector',
        fields: ['tenantId', 'workItemId'],
        justification: "The item's cascade, and the removal of one item's description vector (A11a). The matches read the partial GIN and recency indexes in SQL.",
    },
    {
        model: 'SearchVector',
        fields: ['tenantId', 'commentId'],
        justification: "The comment's cascade, and the removal of a deleted comment's vector (A11a).",
    },
    {
        model: 'PageContent',
        fields: ['tenantId', 'pageId'],
        justification: "PageContentRepository.storedBodyPage walks a workspace's stored bodies in page order for the search rebuild; plainTexts and searchSnippetTexts read named pages (A11d).",
    },
    {
        model: 'PageSearchVector',
        fields: ['tenantId', 'pageId'],
        justification: "The page's cascade, and the removal of a page's vectors (A11d). The matches read the partial GIN and recency indexes in SQL.",
    },
    {
        model: 'PageSearchVector',
        fields: ['tenantId', 'commentId'],
        justification: "The page comment's cascade, and the removal of a deleted comment's vector (A11d).",
    },
    {
        model: 'AttachmentSearchVector',
        fields: ['tenantId', 'workItemId'],
        justification: "The removal of the vectors of a deleted item comment's files (A32g). The matches read the partial GIN and recency indexes in SQL.",
    },
    {
        model: 'AttachmentSearchVector',
        fields: ['tenantId', 'pageId'],
        justification: "The removal of the vectors of a deleted page comment's files (A32g).",
    },
    // ── The PM module's automation (Islestone module A35) ──────────
    {
        model: 'PmAutomationRule',
        fields: ['tenantId', 'triggerEvent', 'status'],
        justification: "AutomationRuleRepository.listForEvent: the workspace's rules that are On and wait for one event; scheduled and countRecurringOn: those on a date or a schedule (A36a).",
    },
    {
        model: 'AutomationEvent',
        fields: ['tenantId', 'gaveUpAt', 'createdAt'],
        justification: 'AutomationEventRepository.waiting: the events nobody is handling, the oldest first, and the purge of those given up.',
    },
    // Running, pending and not succeeded executions are partial indexes, in SQL alone: under row-level security a status is
    // never searched on in an index that names it (A41a, A41d).
    {
        model: 'PmAutomationExecution',
        fields: ['tenantId', 'createdAt'],
        justification: "AutomationExecutionRepository.page: the log, newest first; purgePage: a workspace's executions past the window, the oldest first.",
    },
    {
        model: 'PmAutomationExecution',
        fields: ['tenantId', 'rootExecutionId', 'ruleId', 'entityId'],
        justification: 'AutomationExecutionRepository.ranUnderRoot: whether a rule already ran for an entity in a cascade.',
    },
    // ── The PM module's time entries (Islestone module A19c) ───────
    {
        model: 'TimeEntry',
        fields: ['tenantId', 'userId', 'workDate'],
        justification:
            "repositories/pm/TimeEntryRepository.ts::listForPerson reads a person's week (equality on tenantId and userId, "
            + 'workDate between two dates, ORDER BY workDate, take 1,001), and dayTotal one of its days.',
    },
    {
        model: 'TimeEntry',
        fields: ['tenantId', 'workItemId', 'workDate'],
        justification:
            "TimeEntryRepository.itemPage pages an item's entries, newest first (equality on tenantId and workItemId, ORDER BY "
            + 'workDate desc, id with a keyset cursor, take 51), and itemTotals sums them.',
    },
    // ── The PM module's timesheets (Islestone module A20a) ─────────
    {
        model: 'Timesheet',
        fields: ['tenantId', 'status', 'weekStart'],
        justification:
            'repositories/pm/TimesheetRepository.ts::page lists the weeks waiting for a decision, oldest first, and those decided in the last '
            + '12 weeks (equality on tenantId, status one or IN, a range on weekStart, ORDER BY weekStart, id with a keyset cursor).',
    },
    {
        model: 'BillableRate',
        fields: ['tenantId', 'level', 'effectiveFrom'],
        justification:
            "repositories/pm/BillableRateRepository.ts reads the workspace's rate history dated up to a day (equality on tenantId, a range on "
            + 'effectiveFrom, at most 10,001) and the levels a person\'s week needs, by level and date (A20b).',
    },
    {
        model: 'IntakeInboundEmail',
        fields: ['tenantId', 'projectId', 'createdAt'],
        justification:
            "IntakeEmailRepository.countInboundSince counts an address's emails of the last hour and day on every delivery (equality on "
            + 'tenantId and projectId, a range on createdAt): the address throttle (A9c).',
    },
    {
        model: 'IntakeInboundEmail',
        fields: ['tenantId', 'projectId', 'senderAddressHash', 'createdAt'],
        justification: "IntakeEmailRepository.countInboundSince for one sender's emails to an address in the last hour: the sender throttle (A9c).",
    },
    // ── The PM module's comments by email (Islestone module A38a) ──
    {
        model: 'EmailCommentAddress',
        fields: ['tenantId', 'expiresAt'],
        justification: 'CommentEmailRepository.expiredAddressPage reads the expired reply addresses, oldest first (equality on tenantId, a range on expiresAt, take 1,000): the nightly purge.',
    },
    {
        model: 'InboundCommentEmail',
        fields: ['tenantId', 'addressId', 'receivedAt'],
        justification: "CommentEmailRepository.countInboundSince counts one address's replies of the last hour on every delivery (equality on tenantId and addressId, a range on receivedAt): the address throttle.",
    },
    {
        model: 'InboundCommentEmail',
        fields: ['tenantId', 'receivedAt'],
        justification: "CommentEmailRepository.countInboundSince counts the workspace's replies of the last day on every delivery, and purgeableInboundPage reads those past 30 days (equality on tenantId, a range on receivedAt).",
    },
    // ── An agent's sessions on a work item (Islestone module 6.3a) ──
    {
        model: 'DelegateSession',
        fields: ['tenantId', 'workItemId', 'createdAt'],
        justification:
            "DelegateRepository.listOfItem reads an item's sessions, newest first (equality on tenantId and workItemId, take 10). The live ones of an agent and of a workspace are read through the partial index DelegateSession_live_agent, which the schema cannot name; so are the ended ones whose run here is still to be stopped, through DelegateSession_run_to_stop (6.3c).",
    },
    // ── The PM module's Slack (Islestone module A38b) ──
    {
        model: 'ChatIdentity',
        fields: ['tenantId', 'connectionId', 'linkedAt'],
        justification: "ChatRepository.identitiesOfConnection pages one connection's linked accounts, oldest first (equality on tenantId and connectionId, ORDER BY linkedAt and id, take 51).",
    },
    {
        model: 'ChatChannel',
        fields: ['tenantId', 'createdAt'],
        justification: "ChatRepository.channels reads a workspace's Slack channels, oldest first (equality on tenantId, ORDER BY createdAt and id, take 50), and countChannels counts them (A38e).",
    },
    // ── ERP's payroll (Inflect Business P23) ────────────────────────
    {
        model: 'ErpSickDocument',
        fields: ['tenantId', 'bookId', 'documentStatus', 'dueOn'],
        justification:
            "usecases/erp/hr/benefits/documents.ts lists a book's sick notes and applications by status, the latest due first "
            + '(equality on tenantId, bookId and documentStatus, ORDER BY dueOn, a page at a time).',
    },
    {
        model: 'ErpPayrollRuleReview',
        fields: ['tenantId', 'bookId', 'rulesetHash', 'reviewedAt'],
        justification:
            "usecases/erp/hr/payroll/rule-reviews.ts reads a book's reviews of the shipped rule sets, the latest first "
            + '(equality on tenantId and bookId, rulesetHash one or the shipped few).',
    },
    {
        model: 'ErpPayrollEmployerProfile',
        fields: ['tenantId', 'bookId', 'profileStatus', 'effectiveFrom'],
        justification:
            "usecases/erp/hr/payroll/profiles.ts finds the approved values in force for a month (equality on tenantId, bookId and "
            + 'profileStatus, range and ORDER BY on effectiveFrom), and lists a book\'s values on the same prefix (take bounded).',
    },
    {
        model: 'ErpOvertimeAgreement',
        fields: ['tenantId', 'bookId', 'agreementStatus', 'fromYear'],
        justification:
            "usecases/erp/hr/overtime-agreements.ts finds the approved hours in force in a year (equality on tenantId, bookId and "
            + 'agreementStatus, range and ORDER BY on fromYear), and lists a book\'s agreements on the same prefix (take bounded).',
    },
    // ── The PM module's work items (Islestone module A2b) ──────────
    // Each shape is plan-checked nightly on the 10k seed (tests/pm-perf/plan-checked-queries.ts).
    {
        model: 'WorkItem',
        fields: ['tenantId', 'projectId', 'sortKey', 'id'],
        justification:
            "repositories/pm/WorkItemRepository.ts::list pages a project's items in manual order (equality on tenantId and "
            + 'projectId, ORDER BY sortKey, id with a keyset cursor, take limit + 1); placement reads its neighbours on it.',
    },
    {
        model: 'WorkItem',
        fields: ['tenantId', 'sortKey', 'id'],
        justification: "WorkItemRepository.list across the workspace in manual order (no project filter): the workspace list.",
    },
    {
        model: 'WorkItem',
        fields: ['tenantId', 'assigneeId', 'sortKey', 'id'],
        justification: "WorkItemRepository.list of one person's items in manual order (My Work's assigned list).",
    },
    {
        model: 'WorkItem',
        fields: ['tenantId', 'projectId', 'updatedAt', 'id'],
        justification: "WorkItemRepository.list of a project's items most recently changed first (order 'updated').",
    },
    {
        model: 'WorkItem',
        fields: ['tenantId', 'projectId', 'stateId', 'sortKey'],
        justification: "WorkItemRepository.list of one state's items in a project (a board column).",
    },
    {
        model: 'PmComment',
        fields: ['tenantId', 'workItemId', 'createdAt'],
        justification: "repositories/pm/WorkItemCollabRepository.ts::CommentRepository.list pages an item's live comments newest first (A2c).",
    },
    {
        model: 'PmComment',
        fields: ['tenantId', 'pageId', 'createdAt'],
        justification: "repositories/pm/PageCommentRepository.ts::listForPage reads a page's live comments oldest first (A26b).",
    },
    {
        model: 'PmComment',
        fields: ['tenantId', 'parentCommentId'],
        justification: "repositories/pm/PageCommentRepository.ts::liveReplyIds reads one conversation's replies; the key's cascade walks it (A26b).",
    },
    {
        model: 'WorkItem',
        fields: ['tenantId', 'parentId', 'sortKey'],
        justification: "WorkItemRepository.listSubItems pages an item's sub-items in manual order; the subtree reads walk it.",
    },
    // ── CRM records (Inflect Business P03.1a) ───────────────────────
    {
        model: 'CrmAccount',
        fields: ['tenantId', 'updatedAt'],
        justification:
            'usecases/crm/accounts.ts::listCrmAccounts pages the accounts list: equality on tenantId, '
            + 'ORDER BY updatedAt DESC, id DESC with a keyset cursor, bounded take pageSize + 1. The '
            + 'visibility terms (team or own) and the name search are residual predicates; a status '
            + 'filter uses @@index([tenantId, status, updatedAt]). The merge suggestions read at most '
            + '200 candidates by nameKey through @@index([tenantId, nameKey]).',
    },
    {
        model: 'CrmPerson',
        fields: ['tenantId', 'updatedAt'],
        justification:
            'usecases/crm/people.ts::listCrmPeople pages the people list: equality on tenantId, ORDER '
            + 'BY updatedAt DESC, id DESC with a keyset cursor, bounded take pageSize + 1; visibility and '
            + 'the name search are residual. The suggestions read by emailHash / phoneHash / nameKey, '
            + 'each served by its own tenant-leading index, take 5 or 200.',
    },
    {
        model: 'CrmLead',
        fields: ['tenantId', 'createdAt'],
        justification:
            'usecases/crm/leads.ts::listCrmLeads pages the lead queue: equality on tenantId, ORDER BY '
            + 'createdAt DESC, id DESC with a keyset cursor, bounded take pageSize + 1. "Mine" narrows by '
            + 'owner (@@index([tenantId, ownerUserId, status])), a status filter by '
            + '@@index([tenantId, status, createdAt]); an account profile reads its converted leads by '
            + '@@index([tenantId, convertedAccountId]), take 50.',
    },
    {
        model: 'CrmTimelineEvent',
        fields: ['tenantId', 'accountId', 'createdAt'],
        justification:
            'usecases/crm/timeline.ts::listCrmTimeline reads one subject\'s history: equality on '
            + 'tenantId and exactly one of accountId / personId / leadId, ORDER BY createdAt DESC, id '
            + 'DESC with a keyset cursor, bounded take pageSize + 1. Each subject has its own '
            + '[tenantId, <subject>, createdAt] index; the account one is named here.',
    },
    // ── CRM intake forms and consent (Inflect Business P03.1b) ──────
    {
        model: 'CrmIntakeForm',
        fields: ['tenantId', 'createdAt'],
        justification:
            'usecases/crm/intake-forms.ts::listCrmIntakeForms lists the workspace\'s forms: equality on '
            + 'tenantId, ORDER BY createdAt DESC, id DESC, bounded take pageSize. A status filter is a '
            + 'residual predicate over a handful of forms. The public endpoint reads one form by its '
            + 'unique publicId.',
    },
    {
        model: 'CrmConsentEvent',
        fields: ['tenantId', 'channel', 'contactHash', 'occurredAt'],
        justification:
            'usecases/crm/consent.ts::readDecidingConsentFacts reads the one fact that decides a contact '
            + 'point: equality on tenantId, channel and contactHash, ORDER BY occurredAt DESC (then kind, '
            + 'id), take 1; the purpose terms are residual over that contact point\'s facts.',
    },
    // ── CRM CSV import (Inflect Business P03.3) ─────────────────────
    {
        model: 'CrmImportBatch',
        fields: ['tenantId', 'createdAt'],
        justification:
            'usecases/crm/imports.ts::listCrmImports lists the workspace\'s imports: equality on tenantId, '
            + 'ORDER BY createdAt DESC, id DESC with a keyset cursor, bounded take pageSize + 1. One import '
            + 'is read by its id or its unique [tenantId, importKey].',
    },
    {
        model: 'CrmImportRow',
        fields: ['tenantId', 'batchId', 'status', 'lineNumber'],
        justification:
            'usecases/crm/imports.ts::listCrmImportRows and import-commit.ts read one import\'s rows of one '
            + 'status in file order: equality on tenantId, batchId and status, lineNumber > cursor, ORDER BY '
            + 'lineNumber, bounded take. Mapping reads every row of the import by the unique '
            + '[tenantId, batchId, lineNumber], take rowCount (at most 5,000).',
    },
    {
        model: 'CrmImportJournalEntry',
        fields: ['tenantId', 'batchId', 'createdAt'],
        justification:
            'usecases/crm/import-commit.ts reverses an import newest first: equality on tenantId and '
            + 'batchId, effect and an unstamped reversal as residual predicates, ORDER BY createdAt DESC, '
            + 'id DESC, bounded take 100.',
    },
    // ── CRM deal pipeline (Inflect Business P04) ───────────────────
    {
        model: 'CrmPipeline',
        fields: ['tenantId', 'createdAt'],
        justification:
            'usecases/crm/pipelines.ts::listCrmPipelines lists the workspace\'s pipelines: equality on '
            + 'tenantId, ORDER BY isDefault DESC, createdAt, id, bounded take 20 (the most a workspace '
            + 'keeps). The default is found by the partial unique index on tenantId WHERE isDefault.',
    },
    {
        model: 'CrmStage',
        fields: ['tenantId', 'pipelineId', 'position'],
        justification:
            'usecases/crm/deals.ts reads one pipeline\'s stages in board order: equality on tenantId and '
            + 'pipelineId, ORDER BY position, id, bounded take 200; retirement and the outcome kinds are '
            + 'residual over at most a few dozen stages.',
    },
    {
        model: 'CrmDeal',
        fields: ['tenantId', 'pipelineId', 'createdAt'],
        justification:
            'usecases/crm/deals.ts::listCrmDeals pages one pipeline\'s deals: equality on tenantId and '
            + 'pipelineId, ORDER BY createdAt DESC, id DESC with a keyset cursor, bounded take pageSize + 1. '
            + 'A stage filter and the per-stage totals use [tenantId, pipelineId, stageId, updatedAt]; '
            + 'owner, account and close-date filters each have their own tenant-leading index.',
    },
    {
        model: 'CrmStageChange',
        fields: ['tenantId', 'dealId', 'createdAt'],
        justification:
            'usecases/crm/deals.ts::getCrmDeal reads one deal\'s history: equality on tenantId and dealId, '
            + 'ORDER BY createdAt DESC, toVersion DESC, bounded take 101. A replayed command is read by '
            + 'the unique [tenantId, commandId].',
    },
    {
        model: 'CrmPrivateNote',
        fields: ['tenantId', 'authorUserId', 'accountId', 'createdAt'],
        justification:
            'usecases/crm/private-notes.ts::listCrmPrivateNotes pages the author\'s own notes on one '
            + 'account: equality on tenantId, authorUserId and accountId, ORDER BY createdAt DESC, id DESC '
            + 'with a cursor, bounded take + 1. A deal filter narrows the same rows; the import reversal '
            + 'asks [tenantId, accountId] through crm_accounts_with_private_notes.',
    },
    {
        model: 'CrmProduct',
        fields: ['tenantId', 'active', 'productNameKey'],
        justification:
            'usecases/crm/products.ts::listCrmProducts lists the catalogue: equality on tenantId and active '
            + '(active only unless asked), ORDER BY productNameKey, id with a cursor, bounded take + 1. A name '
            + 'search and a currency filter narrow the same rows.',
    },
    {
        model: 'CrmQuote',
        fields: ['tenantId', 'updatedAt'],
        justification:
            'usecases/crm/quotes.ts::listCrmQuotes pages the quotes the caller may see: equality on tenantId, '
            + 'ORDER BY updatedAt DESC, id DESC with a cursor, bounded take + 1; a deal filter uses '
            + '[tenantId, dealId], and quoteNumber allocation reads the unique [tenantId, quoteNumber].',
    },
    // ── The Training list, paged (#5764 item 6) ─────────────────────
    {
        model: 'TrainingAssignment',
        fields: ['tenantId', 'createdAt'],
        justification:
            'usecases/training.ts::listTrainingAssignments pages the Training list: equality on '
            + 'tenantId, ORDER BY createdAt DESC, id DESC with a keyset cursor on those two columns, '
            + 'bounded take TRAINING_PAGE_SIZE + 1, and a count over the same filters. The search '
            + '(employee / course) and the status filter are residual predicates on that scan. The '
            + 'other reads are served by the existing indexes: the training provider by tenantId '
            + '(bounded take INTERNAL_CHECK_READ_TAKE) and the compliance calendar by '
            + '@@index([tenantId, dueAt]).',
    },
    // ── Internal audit's sampling of the auditor's workpapers (#3677) ──
    {
        model: 'AuditWorkpaperSampleReview',
        fields: ['tenantId', 'assignedToUserId', 'sampledAt'],
        justification:
            'usecases/audit-workpaper-sample-review.ts::listWorkpaperReviews is the reviewer\'s '
            + 'queue: equality on tenantId + assignedToUserId (the caller), unanswered first then '
            + 'sampledAt ascending so the oldest unanswered review leads, bounded take 201. Internal '
            + 'audit\'s overview drops the assignee and is served by @@index([tenantId, sampledAt]), '
            + 'as is the rate\'s groupBy (tenantId, sampledAt >= since); '
            + 'the sweep reads system-wide by outcome and drains by id, and the idempotency key '
            + 'is the tenant-leading @@unique([tenantId, workpaperId]).',
    },
    // ── Legacy access retention sweep (#3317) ───────────────────────
    {
        model: 'LegacyAccessSnapshot',
        fields: ['tenantId', 'pulledAt'],
        justification:
            'jobs/data-lifecycle.ts::purgeLegacyAccessSnapshotsOlderThan scans for snapshots '
            + 'nothing ever consumed: equality on tenantId, range on pulledAt, and NO '
            + 'connectionId or status — a retention sweep is not per-connection. The existing '
            + '[tenantId, connectionId, status, pulledAt] cannot serve that, because pulledAt '
            + 'sits FOURTH and with the middle two columns absent from the predicate only the '
            + 'tenantId prefix is usable, making the scan tenant-wide. The sweep runs daily '
            + 'over every tenant holding snapshots, and the population it scans is largest on '
            + 'the FIRST run after this ships — exactly when the index matters most.',
    },
    {
        model: 'LegacyIdentityAlias',
        fields: ['tenantId', 'connectionId', 'status'],
        justification:
            'usecases/legacy-reconcile.ts loads the ACTIVE aliases for one connection on '
            + 'every run: equality on tenantId + connectionId + status. The status column '
            + 'is in the index because a suspended alias must not be offered to the engine, '
            + 'so the filter is always three-way.',
    },
    // ── Legacy access recertification (Step 4b) ─────────────────────
    {
        model: 'LegacyAccountResolution',
        fields: ['tenantId', 'accountKey', 'createdAt'],
        justification:
            'usecases/legacy-reviewer-actions.ts answers "is the result this reviewer '
            + 'was shown still the LATEST for this account" before accepting any decision: '
            + 'equality on tenantId + accountKey, then createdAt desc with take: 2. It runs '
            + 'once per decision and once per row of a bulk confirmation, so the unindexed '
            + 'form is a table scan per click. createdAt is in the index because the ORDER '
            + 'is what makes the answer "latest" rather than "some".',
    },
    {
        model: 'LegacyAccountResolution',
        fields: ['tenantId', 'executionId', 'outcome'],
        justification:
            'The review queue lists one run: equality on tenantId + executionId, then '
            + 'outcome IN (SUGGESTED, AMBIGUOUS, UNMATCHED) — the three a human has to '
            + 'decide. The existing (tenantId, snapshotId, outcome) does not serve it: a '
            + 'snapshot can have many runs, so filtering by snapshot would return every '
            + 'run ever made against it and the queue would show withdrawn suggestions '
            + 'beside current ones.',
    },
    // ── Legacy access recertification (Step 2a) ─────────────────────
    {
        model: 'LegacyAccount',
        fields: ['tenantId', 'snapshotId', 'accountKey'],
        justification:
            'The payload-hash recompute in usecases/legacy-access-verify.ts pages a '
            + 'snapshot in accountKey order: equality on tenantId + snapshotId, then a '
            + 'range scan on accountKey. The third column is what lets the index serve '
            + 'the ORDER BY as well as the filter, so verification never sorts.',
    },
    // ── Risk (from list-query-indexes.test.ts) ──────────────────────
    {
        model: 'Risk',
        fields: ['tenantId', 'ownerUserId'],
        justification: 'RiskFilters.ownerUserId',
    },
    {
        model: 'Risk',
        fields: ['tenantId', 'score'],
        justification: 'RiskFilters.scoreMin/scoreMax range',
    },
    {
        model: 'Risk',
        fields: ['tenantId', 'inherentScore'],
        justification:
            "listRisks default sort: orderBy: { inherentScore: 'desc' }",
    },
    // ── Control (from list-query-indexes.test.ts) ───────────────────
    {
        model: 'Control',
        fields: ['tenantId', 'ownerUserId'],
        justification:
            'ControlListFilters.ownerUserId (existing [ownerUserId] is not tenant-prefixed)',
    },
    // ── Evidence (from list-query-indexes.test.ts) ──────────────────
    {
        model: 'Evidence',
        fields: ['tenantId', 'status'],
        justification: 'EvidenceListFilters.status',
    },
    {
        model: 'Evidence',
        fields: ['tenantId', 'type'],
        justification: 'EvidenceListFilters.type',
    },
    // EP-3 — the control-detail evidence pull now filters through the
    // EvidenceControlLink join (@@index([tenantId, controlId]) on that
    // model), so the old Evidence.[tenantId, controlId] index is gone.
    {
        model: 'EvidenceControlLink',
        fields: ['tenantId', 'controlId'],
        justification:
            'getControlEvidenceTab / getEvidenceMetrics pull evidence-for-control through the join (evidenceControlLinks.some.controlId + groupBy controlId).',
    },
    // ── Task (from task-list-query-indexes.test.ts) ─────────────────
    {
        model: 'Task',
        fields: ['tenantId', 'priority', 'createdAt'],
        justification:
            "TaskRepository.list() default sort: [{ priority: 'asc' }, { createdAt: 'desc' }]",
    },
    {
        model: 'Task',
        fields: ['tenantId', 'dueAt', 'status'],
        justification:
            "due='overdue' / due='next7d' filter: dueAt range AND status NOT IN (TERMINAL_*)",
    },
    // ── TaskLink (from task-list-query-indexes.test.ts) ─────────────
    {
        model: 'TaskLink',
        fields: ['tenantId', 'entityType', 'entityId'],
        justification:
            'TaskRepository.list() linkedEntityType+linkedEntityId reverse-lookup',
    },
    // ── NIS2 gap-assessment (Nis2GapAssessmentRepository) ───────────
    {
        model: 'Nis2SelfAssessment',
        fields: ['tenantId', 'updatedAt'],
        justification:
            "Nis2GapAssessmentRepository.listAssessments default sort: orderBy { updatedAt: 'desc' }",
    },
    {
        model: 'Nis2SelfAssessmentAnswer',
        fields: ['tenantId', 'assessmentId'],
        justification:
            'Nis2GapAssessmentRepository.listAnswers filters by [tenantId, assessmentId]',
    },
    {
        model: 'Nis2ExternalAssessment',
        fields: ['tenantId', 'createdAt'],
        justification:
            "listNis2ExternalAssessments filters by tenantId, orderBy { createdAt: 'desc' } (#6287)",
    },
    // ── AI-governance self-assessment (ai-gov-self-assessment usecase) ──
    {
        model: 'AiGovSelfAssessment',
        fields: ['tenantId', 'updatedAt'],
        justification:
            "ai-gov-self-assessment.activeAssessment: findFirst by [tenantId, status] orderBy { updatedAt: 'desc' }",
    },
    {
        model: 'AiGovSelfAssessmentAnswer',
        fields: ['tenantId', 'assessmentId'],
        justification:
            'ai-gov-self-assessment getState/raiseFindings filter answers by [tenantId, assessmentId]',
    },
    // ── Agent risk assessment (AgentRiskAssessmentRepository) ───────
    {
        model: 'AgentRiskAssessment',
        fields: ['tenantId', 'agentId'],
        justification:
            'AgentRiskAssessmentRepository.findOpen/findLatestCompleted/listForAgent all filter by [tenantId, agentId]; @@index([tenantId, updatedAt]) covers the findOpen ordering and @@index([tenantId, status]) the status predicate',
    },
    {
        model: 'AgentRiskAssessmentAnswer',
        fields: ['tenantId', 'assessmentId'],
        justification:
            'AgentRiskAssessmentRepository.listAnswers filters by [tenantId, assessmentId]',
    },
    // ── Agent harness scans (#3665) ─────────────────────────────────
    {
        model: 'AgentHarnessScan',
        fields: ['tenantId', 'asOf'],
        justification:
            'agent-harness-scans.listHarnessScans filters by tenantId and orders by asOf desc, bounded take ≤200',
    },
    // ── Third-party application scans (`scanent-integrations/1`) ─────
    {
        model: 'ThirdPartyAppScan',
        fields: ['tenantId', 'asOf'],
        justification:
            'third-party-app-scans.listThirdPartyAppScans and getThirdPartyAppInventory filter by tenantId and order by asOf desc, then createdAt and id; bounded take ≤200 (the list) and ≤51 (the inventory window)',
    },
    // ── Agent-surface rules scans (`scanent-agent-rules/1`) ──────────
    {
        model: 'AgentRuleScan',
        fields: ['tenantId', 'asOf'],
        justification:
            'agent-rule-scans.listAgentRuleScans and getAgentRuleInventory filter by tenantId and order by asOf desc, then createdAt and id; bounded take ≤200 (the list) and ≤51 (the inventory window)',
    },
    // ── Probe runs (`scanent-probes/1`, step 8a) ─────────────────────
    {
        model: 'ProbeRun',
        fields: ['tenantId', 'startedAt'],
        justification:
            'probe-runs.listProbeRuns filters by tenantId and orders by startedAt desc, then createdAt and id; bounded take ≤200',
    },
    {
        model: 'AgentHarnessAcceptance',
        fields: ['tenantId', 'discoveredAgentId'],
        justification:
            'agent-harness-acceptance.listHarnessAcceptances filters by [tenantId, discoveredAgentId?]; the scan ingest and the harness matrix read the in-force acceptances of a set of discovered agents by the same pair',
    },
    {
        model: 'AgentHarnessAcceptance',
        fields: ['tenantId', 'expiresAt'],
        justification:
            'agent-harness-matrix.getHarnessMatrix reads the acceptances still on the clock (unrevoked, expiry not yet processed) by tenantId ordered by expiresAt asc, bounded take ≤201; the compliance calendar\'s loadAgentHarnessAcceptanceEvents ranges the same population on [tenantId, expiresAt] ordered by expiresAt asc, bounded by the per-source limit',
    },
    // ── Agent service-principal link confirmation (#3671) ───────────
    {
        model: 'AgentServicePrincipalConfirmation',
        fields: ['tenantId', 'registeredAgentId'],
        justification:
            "agent-service-principal-confirmation.getServicePrincipalLinkState lists one agent's confirmations by [tenantId, registeredAgentId], ordered by confirmedAt desc, bounded take 20; the live-confirmation lookups add discoveredAgentId and invalidatedAt IS NULL, which the partial unique index one_live_per_link serves",
    },
    // ── Agent ownership transfer (#3698) ────────────────────────────
    {
        model: 'AgentOwnershipTransfer',
        fields: ['tenantId', 'agentId', 'createdAt'],
        justification:
            "AgentOwnershipTransferRepository.listForAgent filters by [tenantId, agentId] and orders by createdAt desc, bounded take 20; the open-transfer lookup reads the same pair (and the partial unique index one_open_per_agent serves its PENDING arm)",
    },
    // ── Agent policy card (AgentPolicyCardRepository) ───────────────
    {
        model: 'AgentPolicyCardVersion',
        fields: ['tenantId', 'cardId'],
        justification:
            'AgentPolicyCardRepository.listVersions filters by [tenantId, cardId] and orders by version desc; the @@unique([tenantId, cardId, version]) covers that ordering and is also the point lookup findVersion makes on every tool call',
    },
];

// ─────────────────────────────────────────────────────────────────────
// LAYER C-completeness — "tenant-index is sufficient" map.
// ─────────────────────────────────────────────────────────────────────
//
// Every tenant-scoped model that is `findMany`'d somewhere in
// `src/app-layer` MUST appear EITHER in `LIST_QUERY_INDEXES` above
// OR in this map. A new `findMany` on a model in neither map fails
// the Layer C-completeness test — the author is forced to triage
// whether that model's list query needs a composite index.
//
// An entry here is the explicit assertion "this model's list query
// is fully covered by Layers A + B — its `findMany`s filter only by
// `tenantId` plus a leading-indexed FK / status column, so no
// curated composite index is needed."

const LIST_MODELS_TENANT_INDEX_SUFFICIENT: Record<string, string> = {
    // ── Who is in a private PM project (Islestone module 8.4d) ──
    ProjectMember:
        'repositories/pm/ProjectAccessRepository.ts::peopleOf reads one project\'s people: equality on tenantId and ' +
        'projectId, served by [tenantId, projectId], at most the 500 a project may hold, sorted in memory; ::guestsOf its at ' +
        'most 50 guests the same way, and ::placesOf one person\'s projects by [tenantId, userId].',
    // ── ERP's master records (Inflect Business P14.1) ──
    ErpCustomer:
        'usecases/erp/master-records.ts::listErpCustomers pages a workspace\'s customers: equality on tenantId, ' +
        'ORDER BY customerNumber, id with a cursor, take + 1, served by the unique [tenantId, customerNumber]; a status ' +
        'filter and a name-key search narrow the same rows ([tenantId, status, legalNameKey] serves the import\'s duplicate check).',
    ErpSupplier:
        'usecases/erp/master-records.ts::listErpSuppliers, the same shape as ErpCustomer over the unique ' +
        '[tenantId, supplierNumber]; the Vendor link is the unique [tenantId, vendorId].',
    ErpItem:
        'usecases/erp/master-records.ts::listErpItems pages items: equality on tenantId, ORDER BY sku, id with a cursor, ' +
        'take + 1, served by the unique [tenantId, sku].',
    ErpUnit:
        'usecases/erp/master-records.ts::listErpUnits lists a workspace\'s units (equality on tenantId, ORDER BY unitCode, ' +
        'take 200), served by the unique [tenantId, unitCode].',
    ErpTaxRegistration:
        'usecases/erp/master-records.ts reads one record\'s registrations (equality on tenantId and customerId or ' +
        'supplierId, take 50), served by [tenantId, customerId] / [tenantId, supplierId].',
    ErpCrmMapping:
        'usecases/erp/record-mappings.ts reads the mappings in force for one CRM or ERP record (served by the partial uniques ' +
        'and [tenantId, crmEntity, crmRecordId]) and lists a workspace\'s mappings bounded at take 200 over [tenantId, ...].',
    ErpBook:
        'usecases/erp/books.ts::listErpBooks lists a workspace\'s books (equality on tenantId, ORDER BY createdAt, take 100), ' +
        'served by [tenantId, status] and the unique [tenantId, code]: a workspace keeps a handful of books.',
    ErpFiscalPeriod:
        'usecases/erp/books.ts reads one book\'s periods (equality on tenantId and bookId, ORDER BY startsOn, take 1200), ' +
        'served by [tenantId, bookId, startsOn].',
    ErpFilingObligation:
        'usecases/erp/filings.ts::listErpFilings lists a workspace\'s register (equality on tenantId, optional bookId/status, ORDER BY deadline, take 200); ' +
        '@@index([tenantId, status, deadline]) leads on tenantId, and a workspace holds a few dozen obligations a year.',
    ErpNapAuthority:
        'usecases/erp/filings.ts::listNapAuthorities lists a workspace\'s authorities (equality on tenantId, ORDER BY validTo, take 200); ' +
        '@@index([tenantId, taxpayerId, status]) leads on tenantId, and a workspace holds a handful of authorities.',
    ErpIssuerRoute:
        'usecases/erp/routing.ts reads one book\'s authority timeline (equality on tenantId and bookId, ORDER BY revision, take 500), ' +
        'served by [tenantId, bookId, effectiveFrom] and the uniques on [bookId, revision] and [bookId, effectiveFrom].',
    ErpRoutedSource:
        'usecases/erp/routing.ts::listErpRoutedSources lists a workspace\'s bindings (equality on tenantId, optional bookId/status, ' +
        'ORDER BY createdAt, take 200), served by [tenantId, bookId, status]; the replay reads use the uniques on ' +
        '[tenantId, eventId] and [tenantId, sourceKind, sourceRef, sourceRevision].',
    ErpSupplierBill:
        'usecases/erp/supplier-bills.ts::listErpSupplierBills lists a workspace\'s bills (equality on tenantId, optional ' +
        'bookId/supplierId/status, ORDER BY createdAt, take 101), served by [tenantId, bookId, status, createdAt]; the duplicate ' +
        'check reads [tenantId, supplierId, billNumberKey], replays the uniques [tenantId, commandId] and [tenantId, bookId, fileSha256].',
    ErpSalesDocument:
        'usecases/erp/sales-documents.ts::listErpSalesDocuments lists a workspace\'s documents (equality on tenantId, optional ' +
        'bookId/status/kind, ORDER BY createdAt, take 101), served by [tenantId, bookId, status, issueDay]; replays read the ' +
        'unique [tenantId, commandId] and the partial uniques on (bookId, number) and (routedSourceId).',
    ErpSelfChargeProtocol:
        'usecases/erp/self-charge-protocols.ts::listErpSelfChargeProtocols lists one book\'s protocols (equality on tenantId and ' +
        'bookId, optional billId/status, ORDER BY number, take 101): a small company issues tens a month, and the leading ' +
        'columns of [tenantId, bookId, protocolDay] narrow it to the book; a bill\'s own is read by [tenantId, billId] and a ' +
        'replay by the unique [tenantId, commandId].',
    ErpVatNumberCheck:
        'usecases/erp/vat-checks.ts reads one number\'s checks newest first (equality on tenantId, viesCountryCode and checkedNumber, ORDER BY ' +
        'requestedAt, take 50), served by [tenantId, viesCountryCode, checkedNumber, requestedAt], and one party\'s (tenantId, partyKind, partyId, ' +
        'ORDER BY requestedAt, take 51) by [tenantId, partyKind, partyId, requestedAt]; replays read the unique [tenantId, commandId].',
    ErpDutyRecord:
        'usecases/erp/duties.ts reads one book\'s newest record per duty and period (tenantId, bookId, DISTINCT ON dutyCode and periodLabel, ' +
        'ORDER BY them and recordNo, take 1000) and one duty\'s history, both served by the unique [tenantId, bookId, dutyCode, periodLabel, recordNo].',
    ErpAllocation:
        'usecases/erp/open-items.ts reads one book\'s allocations of a set of open items (equality on tenantId and bookId, ' +
        'debitItemId/creditItemId IN, take 2000), served by [tenantId, debitItemId] and [tenantId, creditItemId]; replays read ' +
        'the unique [tenantId, commandId].',
    ErpOpenItem:
        'usecases/erp/open-items.ts::keptItems reads one book\'s items on one side (equality on tenantId, bookId and ' +
        'counterpartyKind, optional customerId/supplierId, entryDate <= the day, ORDER BY entryDate, id, take 2001, refused past ' +
        '2000), served by [tenantId, bookId, accountId]: a book keeps one or two control accounts per side, so the leading ' +
        'columns narrow it to the book.',
    // ── ERP's stock master data and purchasing set-up (Inflect Business P25.1a) ──
    ErpWarehouse:
        'usecases/erp/warehouses.ts::listErpWarehouses pages a workspace\'s warehouses: equality on tenantId, ORDER BY ' +
        'warehouseCode, id with a cursor, take + 1, served by the unique [tenantId, warehouseCode]; a status filter by [tenantId, status].',
    ErpBin:
        'usecases/erp/warehouses.ts::getErpWarehouse reads one warehouse\'s bins (equality on tenantId and warehouseId, ORDER BY ' +
        'binCode, take 2000), served by the unique [tenantId, warehouseId, binCode].',
    ErpStockAuthority:
        'usecases/erp/warehouses.ts reads the windows of one warehouse or of one page of warehouses (equality on tenantId, ' +
        'warehouseId in at most 100, ORDER BY validFrom), served by [tenantId, warehouseId, validFrom].',
    ErpItemUnitConversion:
        'usecases/erp/stock-items.ts::getErpStockItem reads one item\'s units (equality on tenantId and itemId, take 200), ' +
        'served by [tenantId, itemId, unitId].',
    ErpItemBarcode:
        'usecases/erp/stock-items.ts::getErpStockItem reads one item\'s barcodes (equality on tenantId and itemId, take 200), ' +
        'served by [tenantId, itemId]; a scan is a findFirst over [tenantId, barcode].',
    ErpSupplierItemTerm:
        'usecases/erp/supplier-terms.ts::listErpSupplierItemTerms pages a workspace\'s terms: equality on tenantId and optionally ' +
        'supplierId or itemId, served by the unique [tenantId, supplierId, itemId] and [tenantId, itemId]; ORDER BY createdAt, id ' +
        'with a cursor and take + 1 sorts one workspace\'s price lists.',
    ErpOpenItemDispute:
        'usecases/erp/open-items.ts reads the open disputes of a set of open items (equality on tenantId and bookId, openItemId ' +
        'IN, disputeStatus OPEN, take n), served by [tenantId, openItemId] and the partial unique on (tenantId, openItemId) WHERE OPEN.',
    ErpDueReminder:
        'usecases/erp/due-reminders.ts::sendErpDueReminders reads one book\'s queued reminders (equality on tenantId and bookId, ' +
        'deliveryStatus, ORDER BY createdAt, take 400), served by [tenantId, bookId, createdAt]; the preview and collection.ts ' +
        'read those of a set of open items (equality on tenantId, openItemId IN), served by the unique [tenantId, openItemId, reminderStage].',
    ErpLateInterestRate:
        'usecases/erp/late-interest-rates.ts reads a workspace\'s recorded half-years (equality on tenantId, ORDER BY fromDay, revision, ' +
        'take 500, two half-years a year) and the last revision of one, served by the unique [tenantId, fromDay, revision].',
    ErpPurchaseOrder:
        'usecases/erp/purchase-orders.ts::listErpPurchaseOrders lists a workspace\'s orders (equality on tenantId, optional ' +
        'status/supplierId/warehouseId, ORDER BY createdAt, id, take 101), served by [tenantId, status, createdAt] and ' +
        '[tenantId, supplierId, createdAt]; numbering and replays read the uniques [tenantId, orderNumber] and [tenantId, commandId].',
    ErpPurchaseOrderLine:
        'usecases/erp/purchase-orders.ts reads one order\'s lines of one revision (equality on tenantId, orderId and revision, ' +
        'ORDER BY lineNo, take 100), served by the unique [tenantId, orderId, revision, lineNo].',
    // ── ERP's stock journal (Inflect Business P25.2a) ──
    ErpStockMovement:
        'usecases/erp/stock-reads.ts::listErpStockMovements pages the journal: equality on tenantId and optionally warehouseId, ' +
        'movementNumber below a cursor, ORDER BY movementNumber DESC, take + 1, served by the unique [tenantId, movementNumber] ' +
        'and by [tenantId, warehouseId, movementNumber].',
    ErpStockMovementLine:
        'usecases/erp/stock-reads.ts reads the lines of one page of movements (equality on tenantId, movementId in at most 100), ' +
        'served by the unique [tenantId, movementId, lineNo].',
    ErpStockBalance:
        'usecases/erp/stock-reads.ts and stock-lines.ts read one warehouse\'s or item\'s balances (equality on tenantId, warehouseId ' +
        'and/or itemId, bounded), served by [tenantId, warehouseId, itemId] and [tenantId, itemId].',
    ErpStockReservation:
        'usecases/erp/stock-lines.ts and stock-reads.ts read the reservations of one warehouse or by id (equality on tenantId, ' +
        'warehouseId, optional itemId, ORDER BY createdAt), served by [tenantId, warehouseId, itemId, createdAt].',
    ErpStockLot:
        'usecases/erp/stock-lines.ts reads the lots a movement names (equality on tenantId, itemId and lotCode in the lines\', or ' +
        'the primary key), served by the unique [tenantId, itemId, lotCode].',
    ErpStockSerial:
        'usecases/erp/stock-lines.ts reads the serials a movement names (equality on tenantId, itemId and serialCode in the lines\'), ' +
        'served by the unique [tenantId, itemId, serialCode].',
    ErpStockActivation:
        'usecases/erp/stock-activations.ts lists one warehouse\'s or a workspace\'s openings (equality on tenantId, optional ' +
        'warehouseId, ORDER BY preparedAt DESC, bounded): @@index([tenantId, warehouseId, preparedAt]); a warehouse has a handful.',
    ErpStockCorrection:
        'usecases/erp/stock-corrections.ts pages corrections (equality on tenantId, optional warehouseId/status, correctionNumber ' +
        'below a cursor, DESC, take + 1), served by the unique [tenantId, correctionNumber] and [tenantId, warehouseId, status, correctionNumber].',
    // ── What the stock is worth, and the evidence of it (Inflect Business P26) ──
    ErpCostClass:
        'usecases/erp/costing/setup.ts reads a workspace\'s classes (equality on tenantId, ORDER BY code, take-bounded), served by the unique [tenantId, code].',
    ErpItemCostClass:
        'usecases/erp/costing reads the classes of the items it values (equality on tenantId, itemId in at most a page), served by the unique [tenantId, itemId].',
    ErpWarehouseBook:
        'usecases/erp/costing reads one book\'s warehouses or a few by id (equality on tenantId and bookId, or warehouseId in), served by [tenantId, bookId] and the unique [tenantId, warehouseId].',
    ErpCostPolicy:
        'usecases/erp/costing reads one book\'s policies (equality on tenantId and bookId, optional policyStatus, ORDER BY revision or effectiveFrom, take-bounded), served by the unique [tenantId, bookId, revision] and [tenantId, bookId, policyStatus, effectiveFrom].',
    ErpValuePool:
        'usecases/erp/costing reads pools by primary key, or one book\'s pools of the items it values (equality on tenantId and bookId, itemId in), served by [tenantId, itemId] and the unique [tenantId, bookId, warehouseId, itemId].',
    ErpValueEntry:
        'usecases/erp/costing/reads.ts pages one pool\'s entries (equality on tenantId and poolId, entryNo below a cursor, DESC, take + 1), served by [tenantId, poolId, entryNo]; a run reads by primary key, movementLineId, transferLineId or salesOrderLineId, each with an index of its own, and a batch by [tenantId, bookId, entryDay].',
    ErpCostLayer:
        'usecases/erp/costing reads the layers of a set of pools (equality on tenantId, poolId in, ORDER BY layerNo), served by the unique [tenantId, poolId, layerNo].',
    ErpCostHold:
        'usecases/erp/costing reads one book\'s waiting stock (equality on tenantId and bookId, clearedByEntryId null, ORDER BY movementNumber, take-bounded) or a few by primary key, served by [tenantId, bookId, clearedByEntryId, movementNumber].',
    ErpCostAdjustment:
        'usecases/erp/costing/reads.ts pages one book\'s adjustments (equality on tenantId and bookId, optional status and kind, adjustmentNo below a cursor, DESC, take + 1), served by the unique [tenantId, bookId, adjustmentNo] and [tenantId, bookId, adjustmentStatus, createdAt].',
    ErpCostAdjustmentLine:
        'usecases/erp/costing reads one adjustment\'s lines (equality on tenantId and adjustmentId, ORDER BY lineNo, take-bounded) or a few by primary key, served by the unique [tenantId, adjustmentId, lineNo].',
    ErpValueBatch:
        'usecases/erp/costing pages one book\'s postings (equality on tenantId and bookId, optional batchStatus, batchNo below a cursor, DESC, take-bounded), served by the unique [tenantId, bookId, batchNo] and [tenantId, bookId, batchStatus].',
    ErpStockExport:
        'usecases/erp/costing/exports.ts pages one book\'s exports (equality on tenantId and bookId, exportNumber below a cursor, DESC, take + 1), served by the unique [tenantId, bookId, exportNumber].',
    ErpBillMatch:
        'usecases/erp/bill-matches.ts::listErpBillMatches pages a workspace\'s matches (equality on tenantId, live, optional state, ' +
        'billId or purchaseOrderId, ORDER BY createdAt, id, take 101), served by [tenantId, live, state, createdAt] and ' +
        '[tenantId, purchaseOrderId, createdAt]; a bill\'s latest is a findFirst over the unique [tenantId, billId, revision].',
    ErpBillMatchLine:
        'usecases/erp/bill-matches.ts reads one match\'s lines (equality on tenantId and matchId, ORDER BY lineNo, take 100), served ' +
        'by the unique [tenantId, matchId, purchaseOrderLineId].',
    ErpBillOrderStatement:
        'usecases/erp/purchasing-screens.ts::listErpBillsWaitingForOrder reads the statements of the bills it lists (equality on ' +
        'tenantId, billId in at most 200, take-bounded), served by the unique [tenantId, billId].',
    // ── ERP's transfers and missing units (Inflect Business P25.2b) ──
    ErpStockTransfer:
        'usecases/erp/stock-transfers.ts pages transfers (equality on tenantId, optional status and either end, transferNumber below a ' +
        'cursor, DESC, take + 1), served by the unique [tenantId, transferNumber] and the two [tenantId, warehouse, status] indexes.',
    ErpStockTransferLine:
        'usecases/erp/stock-transfer-records.ts reads the lines of one transfer (equality on tenantId and transferId, ORDER BY lineNo), ' +
        'served by the unique [tenantId, transferId, lineNo].',
    ErpStockException:
        'usecases/erp/stock-exceptions.ts pages exceptions (equality on tenantId, optional warehouseId, transferId, itemId and state, ' +
        'exceptionNumber below a cursor, DESC, take + 1), served by the unique [tenantId, exceptionNumber] and [tenantId, warehouseId, state].',
    ErpReorderRule:
        'usecases/erp/reorder-rules.ts::listErpReorderRules pages a workspace\'s rules (equality on tenantId, optional warehouseId/itemId/' +
        'supplierId, ORDER BY createdAt, id, take + 1), served by the unique [tenantId, warehouseId, itemId], [tenantId, itemId] and [tenantId, supplierId].',
    ErpReorderProposal:
        'usecases/erp/reorder-proposals.ts pages proposals (equality on tenantId, optional status/warehouseId/itemId/supplierId, ORDER BY ' +
        'proposalNumber DESC, take + 1) and reads one warehouse\'s open ones (take 100), served by the unique [tenantId, proposalNumber], ' +
        '[tenantId, status, proposalNumber] and [tenantId, warehouseId, itemId].',
    // ── ERP's sales orders (Inflect Business P25.3a) ──
    ErpOutlet:
        'usecases/erp/outlets.ts::listErpOutlets lists a workspace\'s outlets (equality on tenantId, optional status, ORDER BY ' +
        'outletRef, bounded), served by the unique [tenantId, outletRef]; a workspace has a handful.',
    ErpSalesOrder:
        'usecases/erp/sales-orders.ts::listErpSalesOrders pages orders (equality on tenantId, optional status, customerId, ' +
        'outletId or customerOrderRef, orderNumber below a cursor, DESC, take + 1), served by the unique [tenantId, orderNumber]; the ' +
        'narrow ones by [tenantId, customerId, createdAt], [tenantId, outletId] and [tenantId, customerOrderRef].',
    ErpSalesOrderLine:
        'usecases/erp/sales-orders.ts and delivery-outcomes.ts read the lines of one order (equality on tenantId and orderId) or by ' +
        'primary key, served by the unique [tenantId, orderId, lineNo].',
    ErpDeliveryOutcome:
        'usecases/erp/delivery-outcomes.ts reads one outlet\'s outcomes in a month (equality on tenantId and outletId, a range on ' +
        'outcomeDay, bounded) and one order\'s, served by [tenantId, outletId, outcomeDay] and [tenantId, orderId].',
    ErpBankAccount:
        'usecases/erp/bank-accounts.ts lists one book\'s bank accounts (equality on tenantId and bookId, optionally status, ' +
        'take 200), served by [tenantId, bookId, accountStatus]: a book keeps at most 50 live ones.',
    ErpBankStatementProfile:
        'usecases/erp/bank-accounts.ts lists one book\'s live mapping profiles (equality on tenantId, bookId and status, ' +
        'take 50), served by [tenantId, bookId, profileStatus].',
    ErpBankStatement:
        'usecases/erp/bank-statements.ts lists one account\'s statements (equality on tenantId and bankAccountId, ORDER BY ' +
        'periodTo DESC, paged), served by [tenantId, bankAccountId, periodTo].',
    ErpBankStatementLine:
        'usecases/erp/bank-statements.ts reads one statement\'s lines (statementId, ORDER BY lineNo), served by the unique ' +
        '[statementId, lineNo], and one account\'s lines in review, served by [tenantId, bankAccountId, lineState].',
    ErpBankMovement:
        'usecases/erp/bank-statements.ts reads one account\'s transactions around a statement\'s days (equality on tenantId ' +
        'and bankAccountId, a bookingDay range), served by [tenantId, bankAccountId, bookingDay].',
    ErpBankFeedConnection:
        'usecases/erp/bank-feeds.ts lists one book\'s feeds (equality on tenantId and bookId, take 100), served by ' +
        '[tenantId, bookId, createdAt].',
    ErpBankFeedCheckpoint:
        'usecases/erp/bank-feeds.ts reads one feed\'s newest checkpoints (connectionId, ORDER BY sequence DESC, take 50), ' +
        'served by the unique [connectionId, sequence].',
    ErpBankMatch:
        'usecases/erp/bank-matches.ts lists one book\'s matches (equality on tenantId and bookId, optionally matchStatus, ' +
        'ORDER BY createdAt DESC, paged), served by [tenantId, bookId, matchStatus, createdAt].',
    ErpBankMatchMovement:
        'usecases/erp/bank-matches.ts reads what matches took of a set of transactions (equality on tenantId, movementId IN), ' +
        'served by [tenantId, movementId].',
    ErpTaxRulesetReview:
        'usecases/erp/tax-rules.ts reads one book\'s reviews of one ruleset (equality on tenantId, bookId, rulesetVersion, ORDER BY createdAt, take n), served by [tenantId, bookId, rulesetVersion, createdAt].',
    ErpTaxApproverSetting:
        'usecases/erp/tax-approver.ts reads one book\'s settings (equality on tenantId and bookId, ORDER BY revision, take 20), served by the unique [tenantId, bookId, revision].',
    ErpTaxCoefficient:
        'usecases/erp/tax-rules.ts lists one book\'s coefficients (equality on tenantId and bookId, ORDER BY taxYear, revision, take 100), served by the unique [tenantId, bookId, taxYear, revision].',
    ErpTaxEntry:
        'usecases/erp/tax-entries.ts::listErpTaxEntries lists one book\'s decisions (equality on tenantId and bookId, optional periodCode and status, keyset on id, take n), served by [tenantId, bookId, periodCode, entryStatus].',
    ErpTaxPackage:
        'usecases/erp/tax-packages.ts::listErpTaxPackages lists one book\'s packages (equality on tenantId and bookId, optional service, period and status, take n), served by the unique [tenantId, bookId, taxService, periodCode, revision].',
    ErpAssetClass:
        'usecases/erp/assets/classes.ts lists one book\'s classes (equality on tenantId and bookId, ORDER BY code, take n), served by the unique [tenantId, bookId, code].',
    FixedAsset:
        'usecases/erp/assets/reads.ts::listErpAssets pages one book\'s assets (equality on tenantId and bookId, optional status and class, ORDER BY assetNumber, take + 1), served by the unique [tenantId, bookId, assetNumber]; the register reads the same rows to a stated cap.',
    FixedAssetComponent:
        'usecases/erp/assets/assets.ts reads one asset\'s components (equality on tenantId and assetId, take n), served by the unique [assetId, componentNo].',
    FixedAssetEvent:
        'usecases/erp/assets reads one asset\'s changes (equality on assetId, ORDER BY eventNo, take n) by the unique [assetId, eventNo], and a book\'s undecided or approved ones (equality on tenantId, bookId and eventStatus) by [tenantId, bookId, eventStatus].',
    FixedAssetSchedule:
        'usecases/erp/cit/source.ts reads the tax schedules of one book\'s assets above the car limit (equality on tenantId, assetId IN, take n), served by [assetId].',
    ErpDepreciationRun:
        'usecases/erp/assets/depreciation.ts lists one book\'s batches (equality on tenantId and bookId, optional period and status, ORDER BY periodCode, runNo, take + 1), served by the unique [tenantId, bookId, periodCode, runNo].',
    ErpDepreciationLine:
        'usecases/erp/assets reads one batch\'s lines (equality on runId, take + 1) by the unique [runId, componentId, schedulePurpose], and one asset\'s charges (equality on assetId, take + 1) by [assetId].',
    ErpActivityReport:
        'usecases/erp/year-end reads one book\'s reports of one year or a few (equality on tenantId and bookId, fiscalYear equal or IN, optional reportStatus, ORDER BY revision, take n), served by the unique [tenantId, bookId, fiscalYear, revision] and [tenantId, bookId, reportStatus].',
    ErpYearInventory:
        'usecases/erp/year-end/inventories.ts reads one book\'s records of one year (equality on tenantId, bookId and fiscalYear, ORDER BY revision, take n), served by the unique [tenantId, bookId, fiscalYear, revision].',
    ErpOwnerDecision:
        'usecases/erp/year-end/owner-decisions.ts reads one book\'s decisions of one year (equality on tenantId, bookId and fiscalYear, ORDER BY decisionNo, take n), served by the unique [tenantId, bookId, fiscalYear, decisionNo].',
    ErpCitProfile:
        'usecases/erp/cit/profile.ts reads one book\'s newest revision (equality on tenantId and bookId, ORDER BY revision DESC, first), and owner-export.ts pages by id, both served by the unique [tenantId, bookId, revision].',
    ErpFilingScope:
        'usecases/erp/filing/scope.ts and support.ts read one book\'s decisions for one filing (equality on tenantId, bookId and filingService, optional scopeStatus, ORDER BY revision, take n), served by the unique [tenantId, bookId, filingService, revision].',
    ErpFilingApproverSetting:
        'usecases/erp/filing/approver.ts reads one book\'s settings (equality on tenantId and bookId, ORDER BY revision, take 20), served by the unique [tenantId, bookId, revision].',
    ErpCitEntry:
        'usecases/erp/cit reads one book\'s entries of one tax year (equality on tenantId, bookId and taxYear, optional kind, take n), served by [tenantId, bookId, taxYear, entryKind].',
    ErpSaftParty:
        'usecases/erp/saft reads the latest details of a set of partners (equality on tenantId, bookId and partyKind, partyId IN, take n), served by the unique [tenantId, bookId, partyKind, partyId, revision].',
    ErpSaftMapping:
        'usecases/erp/saft reads one book\'s mappings of one kind (equality on tenantId, bookId and mappingKind, ORDER BY sourceKey, revision, take n), served by the unique [tenantId, bookId, mappingKind, sourceKey, revision].',
    ErpFilingPacket:
        'usecases/erp/filing/packets.ts lists one book\'s packets (equality on tenantId and bookId, optional service, period and status, take n), served by the unique [tenantId, bookId, filingService, periodLabel, revision].',
    ErpFilingPacketPart:
        'usecases/erp/filing/packets.ts reads one packet\'s pieces of one file (equality on packetId and partKind, ORDER BY partNo), served by the unique [packetId, partKind, partNo].',
    ErpFilingAttempt:
        'usecases/erp/filing/attempts.ts reads one packet\'s or one filing\'s attempts (equality on tenantId and packetId, or filingId, take n), served by [tenantId, packetId] and the unique [tenantId, filingId, attemptNo]; the unresolved list is served by [tenantId, bookId, attemptStatus].',
    ErpFilingAttemptEvent:
        'usecases/erp/filing/attempts.ts reads one attempt\'s steps (equality on attemptId, ORDER BY attemptVersion, take n), served by the unique [attemptId, attemptVersion].',
    ErpCloseApproverSetting:
        'usecases/erp/close/approver.ts reads one book\'s settings (equality on tenantId and bookId, ORDER BY revision, take 20), served by the unique [tenantId, bookId, revision].',
    ErpCloseRun:
        'usecases/erp/close/runs.ts::listErpCloseRuns lists one book\'s closes (equality on tenantId and bookId, optional periodCode, ORDER BY periodCode, revision, take + 1), served by the unique [tenantId, bookId, periodCode, revision]; a year reads its twelve months by the same.',
    ErpCloseSnapshot:
        'usecases/erp/close/runs.ts reads one close\'s snapshots (equality on closeRunId, ORDER BY snapshotNo, take 50), served by the unique [closeRunId, snapshotNo].',
    ErpCloseItem:
        'usecases/erp/close/items.ts reads one close\'s checklist (equality on closeRunId, take n), served by the unique [closeRunId, itemCode].',
    ErpCloseImport:
        'usecases/erp/close/imports.ts lists one book\'s imports (equality on tenantId and bookId, optional periodCode and sourceCode, ORDER BY the same and revision, take + 1), served by the unique [tenantId, bookId, periodCode, sourceCode, revision].',
    ErpCloseAdjustment:
        'usecases/erp/close reads one month\'s entries (equality on tenantId, bookId and periodCode, take n) by [tenantId, bookId, periodCode], and one close\'s (equality on closeRunId, ORDER BY adjustmentNo, take + 1) by the unique [closeRunId, adjustmentNo]; the reversals due read one book\'s posted entries, a handful a month.',
    ErpPeriodReopening:
        'usecases/erp/close/reopenings.ts lists one book\'s requests (equality on tenantId and bookId, optional periodCode, ORDER BY createdAt, take + 1), served by [tenantId, bookId, periodCode, createdAt]; a book has a few a year.',
    ErpReportingProfile:
        'usecases/erp/statements/profiles.ts lists one book\'s profiles (equality on tenantId and bookId, optional fiscalYear, ORDER BY fiscalYear, revision, take 101), served by the unique [tenantId, bookId, fiscalYear, revision].',
    ErpStatementMapping:
        'usecases/erp/statements/source.ts reads one book\'s mappings in force (equality on tenantId and bookId, ORDER BY accountCode, revision, distinct accountCode, take n), served by the unique [tenantId, bookId, accountCode, revision].',
    ErpStatementComparative:
        'usecases/erp/statements/comparatives.ts lists one book\'s prior-year figures (equality on tenantId and bookId, optional fiscalYear, ORDER BY fiscalYear, revision, take 51), served by the unique [tenantId, bookId, fiscalYear, revision].',
    ErpStatementSet:
        'usecases/erp/statements/sets.ts lists one book\'s sets (equality on tenantId and bookId, optional fiscalYear and status, ORDER BY fiscalYear, revision, take + 1), served by the unique [tenantId, bookId, fiscalYear, revision] and [tenantId, bookId, setStatus].',
    ErpStatementSignature:
        'usecases/erp/statements/signatures.ts reads one set\'s signatures (equality on tenantId and setId, take 3), served by the unique [setId, signerRole].',
    ErpPublicationPackage:
        'usecases/erp/statements/publication.ts lists one book\'s packages (equality on tenantId and bookId, optional fiscalYear, ORDER BY fiscalYear, packageNo, take 51), served by the unique [tenantId, bookId, fiscalYear, packageNo].',
    ErpBankMatchTarget:
        'usecases/erp/payment-obligations.ts looks for a payment of an approved amount made outside any batch: the lines of the ' +
        'APPROVED matches of the page\'s book, by ledger account and amount, take 500. Reached through the match, served by ' +
        'ErpBankMatch [tenantId, bookId, matchStatus, createdAt] and then the unique [matchId, position]; the account and the ' +
        'amount are residual.',
    ErpPayee:
        'usecases/erp/payment-payees.ts lists one book\'s payees (equality on tenantId and bookId, optionally payeeStatus, ' +
        'ORDER BY createdAt DESC, paged), served by [tenantId, bookId, payeeStatus, createdAt]; who shares an account is read by ' +
        '[tenantId, payeeAccountHash].',
    ErpPaymentLimit:
        'usecases/erp/payment-limits.ts lists one book\'s limits (equality on tenantId and bookId, optionally bankAccountId and ' +
        'limitStatus, paged), served by [tenantId, bankAccountId, limitStatus]: a book keeps a handful per bank account.',
    ErpPaymentObligation:
        'usecases/erp/payment-obligations.ts lists one book\'s taxes and salaries to pay (equality on tenantId and bookId, ' +
        'optionally kind and status, paged), served by [tenantId, bookId, obligationStatus, dueDay].',
    ErpPaymentBatch:
        'usecases/erp/payment-batches.ts lists one book\'s batches (equality on tenantId and bookId, optionally batchStatus, ' +
        'ORDER BY createdAt DESC, paged), served by [tenantId, bookId, batchStatus, createdAt]; a day\'s total reads ' +
        '[tenantId, bankAccountId, executionDay].',
    ErpPaymentInstruction:
        'Read by batch (the unique [batchId, position]), by what it pays (tenantId and openItemId or obligationId IN, served by ' +
        '[tenantId, openItemId] and [tenantId, obligationId]) and by the match that settled it ([tenantId, settledMatchId]).',
    ErpPaymentApproval:
        'usecases/erp/payment-approvals.ts reads one batch\'s decisions (batchId and revision, take 20), served by the unique ' +
        '[batchId, revision, approverUserId] and [tenantId, batchId].',
    ErpPaymentNotice:
        'usecases/erp/payment-notices.ts reads one payment\'s notices (equality on tenantId and instructionId, ORDER BY createdAt ' +
        'DESC, bounded), served by [tenantId, instructionId, createdAt]; a repeat is found by the unique [tenantId, noticeSource, noticeKey].',
    ErpCashBox:
        'usecases/erp/cash-boxes.ts lists one book\'s cash boxes (equality on tenantId and bookId, optionally boxStatus, take ' +
        '200), served by [tenantId, bookId, boxStatus]: a book keeps at most 50 open ones.',
    ErpCashVoucher:
        'usecases/erp/cash-vouchers.ts lists one book\'s vouchers (equality on tenantId and bookId, optionally cashBoxId and ' +
        'voucherStatus, paged), served by [tenantId, bookId, voucherStatus] and the unique [cashBoxId, voucherNumber].',
    ErpCashCount:
        'usecases/erp/cash-counts.ts lists one book\'s counts (equality on tenantId and bookId, optionally cashBoxId and ' +
        'countStatus, paged), served by [tenantId, cashBoxId, createdAt]: a book keeps at most 50 open boxes.',
    ErpAccountingPolicy:
        'usecases/erp/books.ts reads one book\'s policy revisions (equality on tenantId and bookId, optionally status, ' +
        'ORDER BY revision or effectiveFrom, take 500), served by [tenantId, bookId, status] and the unique [bookId, revision].',
    ErpAccount:
        'usecases/erp/ledger-accounts.ts::listErpAccounts reads one book\'s chart (equality on tenantId and bookId, optional kind ' +
        'or controlKind, ORDER BY code, take 2001), served by [tenantId, bookId, code].',
    ErpDimensionValue:
        'usecases/erp/ledger-accounts.ts::listErpDimensionValues reads one book\'s values (equality on tenantId and bookId, ' +
        'optional dimension, ORDER BY dimension, code, take 2001), served by [tenantId, bookId, dimension].',
    ErpJournal:
        'usecases/erp/journals.ts::listErpJournals reads one book\'s journals (equality on tenantId and bookId, optional status, ' +
        'kind or period, ORDER BY createdAt, id, a page of at most 101), served by [tenantId, bookId, status, entryDate]; the ' +
        'reversal and command look-ups are served by [reversesJournalId] and the unique [bookId, commandKey].',
    ErpJournalLine:
        'usecases/erp/journals.ts reads one journal\'s lines (equality on tenantId and journalId, ORDER BY lineNo, take 200), ' +
        'served by the unique [journalId, lineNo].',
    ErpSourceEvent:
        'usecases/erp/journals.ts::postErpSourceEvent reads the other revisions of one source document (equality on bookId, ' +
        'sourceSystem, documentType, sourceId and effectType, ORDER BY revision, take 100), served by the unique [bookId, ' +
        'sourceSystem, documentType, sourceId, revision, effectType]; a document carries a handful of revisions.',
    ErpEmployment:
        'usecases/erp/hr/employments.ts::listErpEmployments pages the register (equality on tenantId, optional status, ORDER BY employmentNumber), ' +
        'served by the unique [tenantId, employmentNumber] and [tenantId, status]; one workspace keeps one employer\'s people.',
    ErpEmployeeStatutoryRecord:
        'usecases/erp/hr/event-views.ts reads which of one page\'s employees hold a record: equality on tenantId, employeeId IN (…) , ' +
        'take = the page\'s employees, served by the unique [tenantId, employeeId]. Never listed or searched.',
    ErpEmploymentContractVersion:
        'usecases/erp/hr/contracts.ts reads one employment\'s versions (equality on tenantId and employmentId, take 200), ' +
        'served by [tenantId, employmentId, effectiveFrom] and the unique [employmentId, revision].',
    ErpEmploymentEvent:
        'usecases/erp/hr/events.ts lists the open events by deadline (equality on tenantId and status, ORDER BY submitBy, bounded), ' +
        'served by [tenantId, status, submitBy], and one employment\'s events by [tenantId, employmentId].',
    ErpEmploymentSubmission:
        'usecases/erp/hr/submissions.ts reads one event\'s or one employment\'s attempts (take 200), served by the unique ' +
        '[eventId, attempt] and [tenantId, employmentId].',
    ErpShift:
        'usecases/erp/hr/shifts.ts lists one month\'s shifts (equality on tenantId, range on workedOn, optionally one employment, bounded), ' +
        'served by [tenantId, workedOn] and [tenantId, employmentId, workedOn].',
    ErpAbsence:
        'usecases/erp/hr/absences.ts and availability.ts list absences by employment and day range or by status (bounded), ' +
        'served by [tenantId, employmentId, startsOn] and [tenantId, absenceStatus, startsOn].',
    ErpLeaveEntry:
        'usecases/erp/hr/absences.ts reads one employment\'s leave ledger (equality on tenantId and employmentId, ORDER BY entryOn, take 1000), ' +
        'served by [tenantId, employmentId, entryOn].',
    ErpLabourRecord:
        'usecases/erp/hr/labour-records.ts reads named employments\' records of one or two kinds (equality on tenantId, employmentId one or a ' +
        'bounded set, recordKind, bounded), served by [tenantId, employmentId, recordKind] and the unique [employmentId, recordKind, subjectKey, recordNo].',
    ErpTimeMonthApproval:
        'usecases/erp/hr/months.ts reads one month\'s approvals (equality on tenantId and periodCode, ORDER BY revision, bounded), ' +
        'served by [tenantId, periodCode] and the unique [bookId, periodCode, revision].',
    ErpTimeMonthLine:
        'usecases/erp/hr/months.ts reads one approval\'s lines (equality on tenantId and approvalId, bounded), ' +
        'served by the unique [approvalId, employmentId, payCode].',
    ErpPayComponent:
        'usecases/erp/hr/payroll/components.ts reads named employments\' pay components (equality on tenantId, employmentId one or a ' +
        'bounded set, ORDER BY recordedAt, bounded), served by [tenantId, employmentId].',
    ErpPayTerms:
        'usecases/erp/hr/payroll/pay-terms.ts reads named employments\' pay terms (equality on tenantId, employmentId one or a ' +
        'bounded set, ORDER BY termsNumber or effectiveFrom, bounded), served by [tenantId, employmentId] and the unique [employmentId, termsNumber].',
    ErpReliefStatement:
        'usecases/erp/hr/payroll/reliefs.ts reads named employments\' relief statements (equality on tenantId, employmentId one or a ' +
        'bounded set, ORDER BY statementNumber or effectiveFrom, bounded), served by [tenantId, employmentId] and the unique [employmentId, statementNumber].',
    ErpPayRun:
        'usecases/erp/hr/payroll/run-views.ts and runs.ts list one book\'s runs (equality on tenantId and bookId, optionally the month ' +
        'and the status, ORDER BY runNumber or sequence, bounded), served by [tenantId, bookId, periodCode, runStatus] and the unique [bookId, runNumber].',
    ErpPayslip:
        'usecases/erp/hr/payroll reads one run\'s payslips (equality on tenantId and runId, bounded), served by the unique ' +
        '[runId, employmentId], and named employments\' payslips by [tenantId, employmentId].',
    ErpSalaryInstruction:
        'usecases/erp/hr/payroll/instructions.ts reads one run\'s instructions (equality on tenantId and runId, bounded), ' +
        'served by the unique [runId, employmentId].',
    ErpCutover:
        'usecases/erp/cutover/views.ts lists a workspace\'s or one book\'s cutovers, newest first, a page at a time (equality on tenantId and an ' +
        'optional bookId), and usecases/erp/release-gate.ts one book\'s in order; both served by the unique [tenantId, bookId, cutoverNo]. A book has a handful.',
    ErpParallelRun:
        'usecases/erp/cutover/parallel-runs.ts lists one book\'s runs, newest month first (equality on tenantId and bookId, a page at a time), ' +
        'served by [tenantId, bookId, periodCode].',
    ErpParallelCheck:
        'usecases/erp/cutover/parallel-*.ts read one run\'s checks (equality on tenantId and runId, ORDER BY checkKind, revision, bounded), served ' +
        'by the unique [tenantId, runId, checkKind, revision].',
    ErpParallelVariance:
        'usecases/erp/cutover/parallel-*.ts read one run\'s differences (equality on tenantId and runId, bounded), served by ' +
        '[tenantId, runId, varianceStatus] and the unique [tenantId, checkId, lineCode].',
    ErpParallelCertificate:
        'usecases/erp/cutover/parallel-certificate.ts reads one book\'s certificates (equality on tenantId and bookId, take 24), served by the ' +
        'unique [tenantId, bookId, certificateHash]. A book has a handful.',
    ErpStockExportFile:
        'usecases/erp/restore-checks.ts reads a workspace\'s newest stored export files, a sample (equality on tenantId, take-bounded), when a ' +
        'person checks a restore, and usecases/erp/owner-export.ts pages them by id, ten at a time; served by the unique ' +
        '[tenantId, exportId, fileKind]. An export has six files.',
    ErpMigrationPack:
        'usecases/erp/cutover/migration-packs.ts lists one book\'s packs, newest first (equality on tenantId and bookId, fifty at most a page), ' +
        'served by the unique [tenantId, bookId, packNo], and migration-accept.ts reads its accepted ones by [tenantId, bookId, packStatus].',
    ErpMigrationPart:
        'usecases/erp/cutover/migration-support.ts reads one pack\'s parts (equality on tenantId and packId, one per kind of record), served by ' +
        'the unique [tenantId, packId, rowKind].',
    ErpMigrationRow:
        'usecases/erp/cutover/migration-*.ts read one part\'s rows in the order of their lines, a page or a capped part at a time (equality on ' +
        'tenantId and partId, optional rowStatus), served by [tenantId, partId, rowStatus, lineNo] and the uniques on lineNo and sourceId; a ' +
        'record made earlier is found by [tenantId, targetType, targetId].',
    ErpPayrollHistoryMonth:
        'usecases/erp/cutover reads one pack\'s months or a page of rows\' months (equality on tenantId and packId, or a bounded rowId IN), ' +
        'served by the uniques [tenantId, packId, employmentId, periodCode] and [tenantId, rowId].',
    ErpCutoverItem:
        'usecases/erp/cutover/support.ts reads one cutover\'s checklist (equality on tenantId and cutoverId, ORDER BY itemCode, itemSubject, ' +
        'bounded), served by the unique [tenantId, cutoverId, itemCode, itemSubject].',
    ErpCutoverSignature:
        'usecases/erp/cutover/signatures.ts reads the signatures on one freeze (equality on cutoverId and signedHash, one per part), served by ' +
        'the unique [tenantId, cutoverId, capacity, signedHash].',
    ErpCutoverDrill:
        'usecases/erp/cutover/checklist.ts reads one book\'s confirmed drills, the newest per kind (bounded), served by ' +
        '[tenantId, bookId, drillKind, createdAt].',
    ErpNumberFloor:
        'usecases/erp/cutover/figures.ts reads one book\'s number floors (equality on tenantId and bookId, bounded), served by the unique ' +
        '[tenantId, bookId, floorCause, causeId].',
    ErpDeclaration:
        'usecases/erp/hr/declarations reads one month\'s declarations (equality on tenantId, bookId, kind and periodLabel, ORDER BY sequence) ' +
        'and lists a book\'s by month, newest first (bounded), served by [tenantId, bookId, periodLabel] and the unique [bookId, declarationKind, periodLabel, sequence].',
    ErpDeclarationRecord:
        'usecases/erp/hr/declarations reads the records of one or a bounded set of declarations (equality on declarationId, ORDER BY recordPosition, ' +
        'bounded), served by the unique [declarationId, recordPosition].',
    ErpDeclarationColumn:
        'usecases/erp/hr/declarations reads one declaration\'s columns (equality on declarationId, ORDER BY columnPosition, four at most), ' +
        'served by the unique [declarationId, columnPosition].',
    ErpDeclarationLiability:
        'usecases/erp/hr/declarations/payments.ts reads one declaration\'s liabilities (equality on declarationId, one row per liability), ' +
        'served by the unique [declarationId, liability].',
    ErpDeclarationDispute:
        'usecases/erp/hr/declarations/disputes.ts reads named months\' doubts of one book, and lists a book\'s (bounded), served by ' +
        '[tenantId, bookId, periodLabel]; a month has at most one open.',
    ErpDeclarationAttempt:
        'usecases/erp/hr/declarations reads one declaration\'s or certificate\'s attempts (equality, ORDER BY attemptNo, bounded), served by the ' +
        'uniques [declarationId, attemptService, attemptNo] and [certificateId, attemptService, attemptNo], and named commands by [tenantId, commandId].',
    ErpCutoverDomain:
        'usecases/erp/cutover/authority-check.ts and effect-watch.ts read the areas of one company or of the workspace (equality on ' +
        'tenantId, optional bookId and state), which [tenantId, bookId, domain, domainState] leads; a company has five areas per cutover, and every read is capped.',
    ErpPaymentDispatch:
        'usecases/erp/cutover/unsettled-effects.ts reads the unanswered dispatches (equality on tenantId and state), which ' +
        '[tenantId, dispatchState] serves; few are ever open at once, and the read is capped.',
    ErpLostEffect:
        'usecases/erp/cutover/unsettled-effects.ts reads the open lost effects (equality on tenantId and state, optional bookId), which ' +
        '[tenantId, bookId, effectState] leads; rows exist only after a restore, and the read is capped.',
    ErpInsuredPersonDetail:
        'usecases/erp/hr/declarations/details.ts reads named employments\' details (equality on kind, a bounded set of employments), served by ' +
        'the unique [employmentId, detailKind] and [tenantId, employmentId].',
    ErpBenefitChange:
        'Read with the one document it is about ([tenantId, documentId]); listed whole only by the owner export, a page of ids after the last one.',
    ErpNoiMandate:
        'usecases/erp/hr/benefits/mandates.ts lists one book\'s mandates and one signer\'s (equality on tenantId and bookId, bounded; a book has a ' +
        'handful), served by [tenantId, bookId, signerUserId].',
    ErpNoiCertificate:
        'usecases/erp/hr/benefits/certificates.ts lists a book\'s certificates, newest first, a page at a time, served by ' +
        '[tenantId, bookId, certificateStatus], and one document\'s by [tenantId, documentId].',
    // ── ERP's owner export (#6956) lists these tables whole: a page of ids after the last one, in one workspace ──
    ErpTaxFilerProfile:
        'usecases/erp/owner-export.ts pages the revisions of a book\'s filer (equality on tenantId, id after the cursor, ORDER BY id, bounded); a few in ' +
        'a book\'s life, served by the unique [tenantId, bookId, revision].',
    ErpTaxPackageFile:
        'usecases/erp/owner-export.ts pages by id (equality on tenantId, bounded by number and by size); three files a month and book, ' +
        'served by [tenantId, packageId].',
    ErpCitYear:
        'usecases/erp/owner-export.ts pages by id (equality on tenantId, bounded); one row a book and year, served by the unique [tenantId, bookId, taxYear].',
    ErpSaftProfile:
        'usecases/erp/owner-export.ts pages by id (equality on tenantId, bounded); a book has a few revisions, served by [tenantId, bookId].',
    ErpPayrollPostingMap:
        'usecases/erp/owner-export.ts pages by id (equality on tenantId, bounded); a book has a few maps, served by [tenantId, bookId].',
    ErpRehearsalWorkspace:
        'usecases/erp/owner-export.ts pages by id (equality on tenantId); one row a workspace at most, served by the unique [tenantId].',
    ErpDeclarationEmployerDetail:
        'usecases/erp/owner-export.ts pages by id (equality on tenantId, bounded); one row a book, served by [tenantId].',
    ErpOfficialFile:
        'usecases/erp/owner-export.ts pages by id (equality on tenantId, bounded by number and by size), and a filing lists its own few by the unique [tenantId, subjectId, …].',
    ErpYearSettlement:
        'usecases/erp/hr/year-end reads a book and year by the unique [tenantId, bookId, taxYear, employeeId, revision]; owner-export.ts pages by id (equality on tenantId, bounded).',
    ErpYearStatement:
        'usecases/erp/hr/year-end reads a book and year by the unique [tenantId, bookId, taxYear, sequence], a few rows; owner-export.ts pages by id (equality on tenantId, bounded).',
    ErpDeclarationProtocol:
        'usecases/erp/owner-export.ts pages by id (equality on tenantId, bounded by number and by size); one or two an attempt, served by [tenantId, attemptId].',
    // ── The PM module's work configuration (Islestone module A2a) ──
    Team:
        'repositories/pm/TeamRepository.ts lists a workspace\'s teams (equality on tenantId, ORDER BY name, id, take 200), ' +
        'served by the unique [tenantId, name].',
    WorkflowState:
        'repositories/pm/TeamRepository.ts lists one team\'s states (equality on tenantId and teamId, ORDER BY sortKey, id, ' +
        'take 100), served by [tenantId, teamId, sortKey].',
    Project:
        'repositories/pm/ProjectRepository.ts lists the visible projects (equality on tenantId and an optional teamId, ' +
        'ORDER BY name, id, take 200), served by [tenantId, teamId] and the unique [tenantId, keyPrefix]; a workspace ' +
        'holds tens of projects.',
    WorkItemType:
        'repositories/pm/WorkItemTypeRepository.ts lists a workspace\'s types (equality on tenantId, ORDER BY sortKey, id, ' +
        'take 200), served by the unique [tenantId, name]; a workspace holds a handful.',
    Label:
        'repositories/pm/LabelRepository.ts lists the workspace\'s and a team\'s labels (equality on tenantId, an optional ' +
        'teamId, ORDER BY sortKey, id, take 500), served by [tenantId, teamId].',
    WorkItemWatcher:
        "repositories/pm/WorkItemCollabRepository.ts lists one item's watchers (equality on tenantId and workItemId, ORDER BY "
        + 'createdAt, userId, take 50), served by [tenantId, workItemId] (A2c).',
    WorkItemLink:
        "repositories/pm/WorkItemCollabRepository.ts lists one item's links (equality on tenantId and workItemId, ORDER BY "
        + 'createdAt DESC, id DESC, take 50), served by [tenantId, workItemId] (A2c).',
    WorkItemRelation:
        "repositories/pm/WorkItemRelationRepository.ts lists one item's relations in each direction (equality on tenantId and "
        + 'fromId, or tenantId and toId, ORDER BY createdAt, id, take 100), served by the unique [tenantId, fromId, type, toId] '
        + 'and [tenantId, toId, type] (A2b).',
    RecipientList:
        "repositories/pm/RecipientListRepository.ts lists one scope's lists (equality on tenantId and projectId, archivedAt null, ORDER BY "
        + 'projectId, name, id, take 200), or those usable on some projects (projectId null or IN, take 2,000), served by '
        + '[tenantId, projectId, archivedAt] (A12g).',
    RecipientListMember:
        "repositories/pm/RecipientListRepository.ts reads some lists' people (equality on tenantId, listId IN, at most 500 a list), "
        + 'served by [tenantId, listId] (A12g).',
    PmNotificationPreference:
        "repositories/pm/PmNotificationPreferenceRepository.ts reads the choices of the named people (equality on tenantId, "
        + 'userId IN at most a page of members, type IN), served by the primary key [tenantId, userId, type] (A12e).',
    TenantModuleRole:
        'repositories/pm/PmMemberRepository.ts reads the PM roles of the people a work item names (equality on tenantId '
        + 'and module, userId IN at most the named people), served by the primary key [tenantId, userId, module] (A2b).',
    WorkItemLabel:
        'repositories/pm/LabelRepository.ts drains one label\'s rows (equality on tenantId and labelId, ORDER BY workItemId, ' +
        'take 500), served by [tenantId, labelId, workItemId].',
    CustomField:
        "repositories/pm/CustomFieldRepository.ts lists one project's fields (equality on tenantId and projectId, ORDER BY "
        + 'sortKey, id, take 50) and reads the given ids; served by [tenantId, projectId, sortKey] (A5a).',
    WorkItemTypeField:
        "repositories/pm/FieldSetRepository.ts lists the workspace's built-in rules (equality on tenantId, builtInField not null, "
        + "take 5,000), some types' rules in one project (typeId IN) and one project's rules; served by [tenantId, typeId] and "
        + '[tenantId, projectId, typeId]; at most ten built-in rules a type, and only fields with a rule (A10b).',
    CustomFieldValue:
        "repositories/pm/CustomFieldRepository.ts reads one item's values (equality on tenantId and workItemId, ORDER BY id, "
        + "take 200) and one item's held options of a field; served by [tenantId, workItemId] (A5a).",
    SavedView:
        "repositories/pm/SavedViewRepository.ts lists the views a person may read (equality on tenantId, the person's own or "
        + 'SHARED, an optional projectId, ORDER BY name, id, take 201), served by [tenantId, createdByUserId, projectId] and '
        + '[tenantId, visibility, projectId]; a workspace holds tens of views (A5a).',
    Cycle:
        "repositories/pm/CycleRepository.ts lists a team's or the workspace's cycles (equality on tenantId and teamId, ORDER BY "
        + "startsOn, id, take 500), served by [tenantId, teamId, startsOn]; the rollover's open cycles by [tenantId, completedAt, "
        + 'endsOn]; a team makes a cycle a fortnight (A6a).',
    ProjectIntake:
        "repositories/pm/IntakeRepository.ts lists the intakes of a set of projects (equality on tenantId, projectId IN, take 500), "
        + 'served by [tenantId, projectId]; one per project (A8).',
    IntakeNotifyMember:
        "repositories/pm/IntakeRepository.ts lists the notify lists of a set of projects (equality on tenantId, projectId IN), "
        + 'served by [tenantId, projectId]; a handful of members a project (A8).',
    IntakeForm:
        "repositories/pm/IntakeRepository.ts lists a set of projects' forms (equality on tenantId, projectId IN, archivedAt, take 200), "
        + 'served by [tenantId, projectId, archivedAt]; a project holds a handful (A8).',
    PublicLink:
        "repositories/pm/PublicLinkRepository.ts lists a workspace's public links (equality on tenantId, lastDay from today, ORDER BY "
        + 'lastDay, id, take 200) and those a project, a page or a person ends, served by the unique [tenantId, projectId] and '
        + '[tenantId, pageId]; a workspace holds at most 200 (PUBLIC_LINKS_PER_WORKSPACE, 8.4e).',
    Firm:
        "repositories/pm/FirmRepository.ts reads a workspace's firms whole (equality on tenantId, ORDER BY id, take 501) and one of them "
        + 'by its name (tenantId + nameHash), served by the unique [tenantId, nameHash]; a workspace holds at most 500 '
        + '(FIRMS_PER_WORKSPACE, 8.4h).',
    FirmMember:
        'repositories/pm/FirmRepository.ts reads who is from a firm (equality on tenantId, or tenantId + userId IN …, ORDER BY userId, '
        + 'take 5000), served by the primary key [tenantId, userId]; one row a member at most (8.4h).',
    ProjectGuestInvite:
        "repositories/pm/GuestRepository.ts lists the waiting invitations of one project (equality on tenantId and projectId, ORDER BY "
        + 'createdAt, inviteId, take 1000), served by [tenantId, projectId], and the projects of one invitation, served by the primary '
        + 'key; a workspace holds at most 200 guests and invitations (GUESTS_PER_WORKSPACE, 8.4g).',
    IntakeFollowUp:
        "repositories/pm/IntakeEmailRepository.ts lists one request's later emails (equality on tenantId and requestId, ORDER BY "
        + 'createdAt, id, take 200), served by [tenantId, requestId, createdAt]; a handful a request (A9c).',
    IntakeBlockedSender:
        "repositories/pm/IntakeEmailRepository.ts lists the workspace's and a set of projects' blocks (equality on tenantId, ORDER BY "
        + 'createdAt desc, id, take 500) and looks one address up by [tenantId, addressHash]; a workspace holds tens (A9c).',
    WorkItemReviewRound:
        "repositories/pm/ReviewRepository.ts lists one item's rounds (equality on tenantId and workItemId, ORDER BY number desc, "
        + 'take 50), served by the unique [tenantId, workItemId, number], and the two newest of each item of a page by '
        + 'the hash index on workItemId (A41d); an item has a handful (A13a).',
    WorkItemTypeReviewStep:
        "repositories/pm/TypeReviewStepRepository.ts lists one type's default steps (equality on tenantId and typeId, ORDER BY "
        + 'position, take 20), served by the unique [typeId, position] and [tenantId, typeId] (A13b).',
    WorkItemReviewer:
        "repositories/pm/ReviewRepository.ts reads a step's reviewers, served by the unique [stepId, userId], and a person\'s rows "
        + 'still asked (equality on tenantId and userId, outcome and withdrawnAt null, take 2,000) by [tenantId, userId, withdrawnAt, outcome, stepId, workItemId] (A13a, A41d).',
    DelegateEntry:
        "repositories/pm/DelegateRepository.ts reads each session's last entries in order (equality on tenantId and sessionId, a range on seq), and the proposals those entries name (6.3e), served by the unique [tenantId, sessionId, seq] (6.3a).",
    PmProposalResult:
        "repositories/pm/PmProposalResultRepository.ts reads the agent that wrote each comment of one page by itself (equality on tenantId, commentId in a page, take the page), served by [commentId, workItemId, tenantId] (6.3e), and the one that made an item (equality on tenantId and workItemId, one row), served by [workItemId, tenantId] (H7).",
    PmPlanResult:
        'repositories/pm/PmPlanResultRepository.ts asks which of a few named proposals made their plan (equality on tenantId, proposalId in them, take their count), served by the unique [tenantId, proposalId] (7.1a).',
    ProjectKeyPrefix:
        "usecases/pm/owner-export.ts pages the workspace's prefixes by prefix (equality on tenantId, prefix above the last, take the page), served by the primary key [tenantId, prefix] (8.3a).",
    WorkItemKeyAlias:
        "usecases/pm/owner-export.ts pages the workspace's old keys in the order of the key (tenantId, projectId and number above the last, take the page), served by the primary key [tenantId, projectId, number]; there is one row for each move of an item to another project (8.3a).",
    StatusReportDefinition:
        "repositories/pm/StatusReportRepository.ts reads one project's definitions by name (equality on tenantId and projectId, at most 50), served by [tenantId, projectId], and those naming a person (equality on tenantId and ownerUserId), served by [tenantId, ownerUserId] (7.4b); "
        + 'scheduledPage reads those whose drafts start by themselves (equality on tenantId and autoDraft, id above the last, ORDER BY id, take 100), served by [tenantId, autoDraft, id] (7.4c).',
    KnowledgeSource:
        'repositories/pm/KnowledgeSourceRepository.ts lists what is due for the knowledge index (equality on tenantId, dueAt <= now, '
        + 'ORDER BY dueAt DESC, id, at most DUE_SOURCES_MAX), served by [tenantId, dueAt] (6.5b1), and asks which of at most a thousand '
        + 'named records it has a row of, served by the unique [tenantId, workItemId, pageId, commentId], [tenantId, pageId] and [tenantId, commentId] (6.5b2).',
    WorkItemRecurrence:
        "repositories/pm/RecurrenceRepository.ts reads a workspace's due repeats (equality on tenantId, nextOccurrenceOn <= a "
        + 'horizon, ORDER BY nextOccurrenceOn, id, take 1,000), served by [tenantId, nextOccurrenceOn] (A7d).',
    ProjectTemplate:
        "repositories/pm/ProjectTemplateRepository.ts lists a workspace's project templates (equality on tenantId, ORDER BY "
        + 'sortKey, id, take 200), served by [tenantId, sortKey]; a workspace holds a handful (A7c2).',
    WorkItemTemplate:
        "repositories/pm/WorkItemTemplateRepository.ts lists a project's item templates (equality on tenantId and projectId, ORDER BY "
        + 'sortKey, id, take 200), served by [tenantId, projectId, sortKey]; a project holds a handful (A7c1).',
    Milestone:
        "repositories/pm/MilestoneRepository.ts lists a project's milestones (equality on tenantId and projectId, ORDER BY "
        + 'sortKey, id, take 200), served by [tenantId, projectId, sortKey], and the views\' milestones of a set of projects '
        + '(projectId IN, take 2,000) by the same index; a project holds a handful (A7a).',
    Page:
        "repositories/pm/PageRepository.ts lists one parent's live children in a tree (equality on tenantId, projectId, parentId and "
        + 'deletedAt null, ORDER BY sortKey, id, take 201), served by [tenantId, projectId, parentId, sortKey] and the partial '
        + 'indexes Page_live_project_tree and Page_live_workspace_tree of its migration; a delete group by [tenantId, deletionId]. '
        + 'The title search reads one workspace\'s live pages, at most 50 returned, until the search areas bring its indexes. Each '
        + 'list is plan-checked nightly on the 10k seed (A24).',
    Goal:
        "repositories/pm/GoalRepository.ts lists the workspace's goals (equality on tenantId, ORDER BY id, take 2,000, sorted in "
        + 'memory by status, due date and title), a goal\'s live children by [tenantId, parentId], a delete group by '
        + '[tenantId, deletionId] and a member\'s goals on removal by [tenantId, leadUserId]; a workspace holds tens (A16).',
    Initiative:
        "repositories/pm/InitiativeRepository.ts lists the workspace's initiatives (equality on tenantId, ORDER BY id, take 2,000, "
        + 'sorted in memory), a goal\'s by [tenantId, goalId], a delete group by [tenantId, deletionId] and a member\'s on '
        + 'removal by [tenantId, leadUserId]; a workspace holds tens (A16).',
    CalendarConnection:
        "repositories/pm/CalendarSyncRepository.ts reads a member's own connections (equality on tenantId and userId, ORDER BY provider, "
        + 'take 2) and those of the people a change names (userId IN), served by the unique [tenantId, userId, provider], and a '
        + "workspace's by state (ORDER BY id, take 5,000), served by [tenantId, state] (A18a).",
    ChatConnection:
        "repositories/pm/ChatRepository.ts reads a workspace's connections, five at most (equality on tenantId, ORDER BY createdAt, take 10), "
        + 'served by [tenantId, state]; the receiver finds one by its Slack team through the unique [provider, providerWorkspaceId] (A38b).',
    CalendarSyncedEvent:
        "repositories/pm/CalendarSyncRepository.ts reads one connection's rows (equality on tenantId and connectionId, ORDER BY id, "
        + 'take 5,000), served by [tenantId, connectionId, state]; a run holds at most about 1,200 (A18a).',
    ApiKeyProjectLimit:
        "repositories/pm/ApiKeyLimitRepository.ts reads the limits of a workspace's listed keys (equality on tenantId, an IN on apiKeyId, "
        + 'ORDER BY apiKeyId), served by [tenantId, apiKeyId]; one row a limited key (A37a).',
    ApiIdempotentRequest:
        "repositories/pm/ApiIdempotencyRepository.ts reads one row by its unique [tenantId, apiKeyId, idempotencyKeyHash], and the nightly purge reads a "
        + "workspace's rows past their expiry (equality on tenantId, a range and ORDER BY on expiresAt, take 5,000), served by [tenantId, expiresAt] (A37b).",
    Webhook:
        "repositories/pm/WebhookRepository.ts lists a workspace's webhooks (equality on tenantId, deletedAt null, ORDER BY name in memory of at most 25 live "
        + 'ones), those that listen to an event and those due a hold, all served by [tenantId, deletedAt, status] (A37c).',
    WebhookDelivery:
        "repositories/pm/WebhookRepository.ts pages one webhook's log (equality on tenantId and webhookId, ORDER BY createdAt DESC, id), served by "
        + '[tenantId, webhookId, createdAt DESC, id], a status being a filter on that walk (A41d); the upkeep reads the waiting '
        + 'and the claimed ones by two partial indexes (tenantId, nextAttemptAt; tenantId, leaseUntil) and the purge by [tenantId, createdAt] (A37c).',
    WorkImport:
        "repositories/pm/ImportRepository.ts lists a workspace's imports (equality on tenantId, ORDER BY createdAt DESC, id, take 50), served by "
        + '[tenantId, createdAt]; the watchdog and the nightly purge read the same few rows by tenantId, and the one in progress is a partial unique index (A39a).',
    ImportStagedEntity:
        "repositories/pm/ImportRepository.ts walks one import's rows in write order (equality on tenantId and workImportId, a range and ORDER BY on ordinal, "
        + 'take at most 500), served by the unique [tenantId, workImportId, ordinal]; the rows of one outcome are a filter on that walk (A39a).',
    ImportedEntity:
        "repositories/pm/ImportRepository.ts reads a chunk's records by the unique key, or on text alone by [tenantId, sourceWorkspaceId, sourceEntityId], one "
        + "import's in id order by [tenantId, firstImportId, id], and a source's key by [tenantId, sourceKey] (A39a); what a row came from by [tenantId, recordId] (A39d).",
    ImportSource:
        "repositories/pm/ImportRepository.ts lists a workspace's connected sites (equality on tenantId, ORDER BY createdAt DESC, take 50), served by "
        + '[tenantId, createdAt]; the live one of a site is the partial unique ImportSource_one_live_per_source, and the expiry and a removal read the same few rows (A39d).',
    ImportedChange:
        "repositories/pm/ImportRepository.ts pages one item's imported history (equality on tenantId and workItemId, a range and ORDER BY on occurredAt, id, "
        + 'take 101), served by [tenantId, workItemId, occurredAt, id] (A39d).',
    ImportPersonMatch:
        "repositories/pm/ImportRepository.ts lists one import's people (equality on tenantId and workImportId, ORDER BY sourceUserId, take 5,000), served by the "
        + 'unique [tenantId, workImportId, sourceUserId] (A39a).',
    Attachment:
        "repositories/pm/FileRepository.ts lists one file's placements (equality on tenantId and storedFileId, ORDER BY id, take 500), served by "
        + '[tenantId, storedFileId], and the removed ones past the window, served by [tenantId, deletedAt] (A31a).',
    FileUpload:
        "repositories/pm/FileRepository.ts lists a workspace's upload ids once, at its purge (equality on tenantId); an upload lives a day. The caps count "
        + 'by [tenantId, workItemId] and [tenantId, pageId], and the sweep reads by [tenantId, expiresAt] (A31a, A32a).',
    StoredFileRemoval:
        "repositories/pm/FileRepository.ts reads one workspace's queue a page at a time (equality on tenantId, ORDER BY id, take 200), served by "
        + '[tenantId, id]; a row lives a quarter of an hour (A31a).',
    TimeOff:
        "repositories/pm/TimeOffRepository.ts reads one person's dates in a window or by name (equality on tenantId and userId, a range or "
        + 'IN on day, ORDER BY day), served by the unique [tenantId, userId, day] (A21a).',
    MemberCapacity:
        "repositories/pm/WorkloadRepository.ts reads a person's capacity rows, newest first, take 200, and those of the named people "
        + '(equality on tenantId, userId one or IN, ORDER BY userId, effectiveFrom), served by the unique [tenantId, userId, effectiveFrom] (A21a).',
    ElectricalEquipment:
        "repositories/pm/ElectricalEquipmentRepository.ts lists the workspace's library, or the kinds asked for (equality on tenantId, an IN on "
        + 'kind, ORDER BY kind, manufacturer, model, id, take 2000: the library is capped at that), and one kind\'s names, served by [tenantId, kind] (A34b).',
    Checklist:
        "repositories/pm/ChecklistRepository.ts lists the workspace's checklists and those of the visible projects, or one scope's "
        + '(equality on tenantId, projectId null, equal or IN, archivedAt null, ORDER BY projectId, name, id, take 500), served by '
        + '[tenantId, projectId, name] (A33a).',
    ChecklistVersion:
        "repositories/pm/ChecklistRepository.ts lists one checklist's versions (equality on tenantId and checklistId, ORDER BY number "
        + 'desc, take 200), served by [tenantId, checklistId, number] (A33a).',
    ChecklistSection:
        "repositories/pm/ChecklistRepository.ts reads one version's sections (equality on tenantId and versionId, ORDER BY position, "
        + 'at most 30), served by [tenantId, versionId, position] (A33a).',
    ChecklistCheck:
        "repositories/pm/ChecklistRepository.ts reads one version's checks (equality on tenantId and versionId, ORDER BY position, "
        + 'at most 300), served by [tenantId, versionId, position] (A33a).',
    ChecklistRecord:
        'repositories/pm/ChecklistRecordRepository.ts reads the records a few bells are about by primary key (id IN, bounded by the ids; '
        + 'A32d); its lists are raw statements on [tenantId, projectId, status, startedAt] and [tenantId, checklistId, startedAt] (A33b).',
    CheckResult:
        "repositories/pm/ChecklistRecordRepository.ts reads one record's results (equality on tenantId and recordId, take 2,400), counts a "
        + "page's (recordId IN) and finds the one that opened an item (workItemId), served by [tenantId, recordId] and [tenantId, workItemId] (A33b).",
    ChecklistSignOff:
        "repositories/pm/ChecklistRecordRepository.ts reads one record's sign-offs (equality on tenantId and recordId, take 480) and clears a "
        + 'leaving member (signerUserId), served by [tenantId, recordId] and [tenantId, signerUserId] (A33b).',
    Dashboard:
        "repositories/pm/DashboardRepository.ts lists a person's own dashboards and every shared one (equality on tenantId, the "
        + "person's own or SHARED, ORDER BY name, id, take 201) and counts a person's (equality on tenantId and createdByUserId), "
        + 'served by [tenantId, createdByUserId] and [tenantId, visibility]; a workspace holds tens of dashboards (A23b).',
    WorkingCalendar:
        "repositories/pm/WorkingCalendarRepository.ts lists the workspace's calendars (equality on tenantId, ORDER BY teamId, id, take "
        + '1,000), one per team and one for the workspace, served by [tenantId, teamId] (A14).',
    CycleSchedule:
        "repositories/pm/CycleRepository.ts lists the workspace's schedules (equality on tenantId, take 500), one per team, "
        + 'served by [tenantId, teamId] (A6a).',
    WorkItemTransition:
        "repositories/pm/WorkItemTransitionRepository.ts reads the items ever in a cycle (equality on tenantId and cycleId, "
        + 'DISTINCT workItemId, take 5,001), served by [tenantId, cycleId, workItemId], and those items\' rows (equality on '
        + 'tenantId, workItemId IN, at <= now, take 100,000), served by [tenantId, workItemId, at] (A6b).',
    DsarPersonExport:
        'usecases/person-export/person-exports.ts reads one request\'s exports newest first (equality on tenantId ' +
        'and requestId, ORDER BY preparedAt DESC, id DESC, take 50), served by [tenantId, requestId]: a request has a ' +
        'handful; the daily expiry reads by status and date across workspaces, served by [tenantId, status, linkExpiresAt] ' +
        'and the unique linkTokenHash for a public open.',
    CrmQuoteDocumentLink:
        'usecases/crm/quote-documents.ts reads one revision\'s customer links newest first (equality on tenantId ' +
        'and revisionId, ORDER BY createdAt DESC, take 100), served by [tenantId, revisionId, createdAt]; a ' +
        'replayed command is read by the unique [tenantId, commandId] and a public open by the unique tokenHash.',
    CrmQuoteDocument:
        'usecases/crm/invoice-intents.ts reads one revision\'s stored offer PDFs (equality on tenantId and revisionId, ' +
        'at most one per language, take 10), served by the unique [tenantId, revisionId, locale]; usecases/crm/' +
        'quote-documents.ts reads one language\'s document by that same unique key.',
    CrmInvoiceIntent:
        'usecases/crm/invoice-intents.ts reads the finance queue newest first (equality on tenantId and an optional ' +
        'status, ORDER BY offeredAt DESC, id DESC, keyset paged, take 101), served by [tenantId, status, offeredAt]; a ' +
        'revision\'s entry is read by the unique [tenantId, revisionId] and the quote page\'s by quoteId within one ' +
        'workspace\'s handful of accepted quotes.',
    CrmInvoiceHandoffBatch:
        'usecases/crm/invoice-handoffs.ts lists a workspace\'s handoffs newest first (equality on tenantId, ORDER BY ' +
        'createdAt DESC, id DESC, keyset paged, take 101), served by [tenantId, createdAt]; a replayed command is read ' +
        'by the unique [tenantId, commandId] and the next number by the unique [tenantId, batchNumber].',
    CrmInvoiceHandoffRow:
        'usecases/crm/invoice-handoffs.ts reads one handoff\'s rows in order (equality on tenantId and batchId, ORDER ' +
        'BY position, take 100), served by the unique [tenantId, batchId, position]; an entry\'s own row is read by ' +
        '[tenantId, intentId].',
    CrmInvoiceLink:
        'usecases/crm/invoice-intents.ts reads one entry\'s references newest first (equality on tenantId and ' +
        'intentId, take 50), served by [tenantId, intentId, state]; invoice-links.ts finds a number effective ' +
        'elsewhere by [tenantId, externalReferenceKey, state] and a replayed command by the unique [tenantId, commandId].',
    CrmInvoiceErpNotice:
        'usecases/crm/invoice-intents.ts reads one entry\'s ERP invoices, unsettled first (equality on tenantId and ' +
        'intentId, take 50), served by [tenantId, intentId, receivedAt]; ' +
        'invoice-evidence-chain.ts reads the unsettled ones oldest first (settledAt IS NULL, take 2001) by ' +
        '[tenantId, settledAt, receivedAt].',
    CrmQuoteLine:
        'usecases/crm/invoice-issue.ts reads one accepted revision\'s lines in order to build the invoice draft ' +
        '(equality on tenantId and revisionId, ORDER BY position, take 500), served by the unique ' +
        '[tenantId, revisionId, position].',
    CrmInvoiceAttempt:
        'usecases/crm/invoice-intents.ts reads one entry\'s attempts newest first (equality on tenantId and intentId, ' +
        'ORDER BY attemptNumber DESC, take 50), served by the unique [tenantId, intentId, attemptNumber]; ' +
        'invoice-issue.ts reads a replayed command by the unique [tenantId, commandId] or [tenantId, resolveCommandId].',
    CrmInvoiceBalanceObservation:
        'usecases/crm/invoice-status-view.ts reads one entry\'s balance observations newest first (equality on ' +
        'tenantId and intentId, ORDER BY observedAt DESC, id DESC, take 501; an entry keeps at most 500), served by ' +
        '[tenantId, intentId, observedAt]; invoice-status.ts reads one invoice\'s rows by [tenantId, linkId] and a ' +
        'replayed command by the unique [tenantId, commandId].',
    CrmInvoiceStatusFact:
        'usecases/crm/invoice-status-view.ts reads one entry\'s facts newest first (equality on tenantId and ' +
        'intentId, ORDER BY recordedAt DESC, id DESC, take 501; an entry keeps at most 500), served by ' +
        '[tenantId, intentId, recordedAt]; invoice-status.ts reads one invoice\'s facts by [tenantId, linkId] and a ' +
        'replayed command by the unique [tenantId, commandId].',
    CrmAccountingFixtureInvoice:
        'usecases/crm/invoice-issue.ts reads the synthetic book of one fixture connection (equality on tenantId and ' +
        'connectionId, ORDER BY createdAt, bookNumber, take 1000), served by [tenantId, connectionId, createdAt]; one ' +
        'invoice is read by the unique [tenantId, connectionId, bookInvoiceId].',
    CrmAccountingConnection:
        'usecases/crm/accounting-connections.ts lists a workspace\'s connections (equality on tenantId, at most 20 ' +
        'rows by a creation limit, ORDER BY connectionLabel, take 20); the label is checked by the unique ' +
        '[tenantId, connectionLabelKey] and the workspace\'s rows are served by [tenantId, createdAt].',
    CrmChannelConnection:
        'usecases/crm/channel-connections.ts lists a workspace\'s connections (equality on tenantId, live ones at ' +
        'most 20 by a creation limit, revoked ones only on request, take 200), served by [tenantId, kind, createdAt]; ' +
        'an address is checked by the partial unique live index on [tenantId, kind, channelAddressHash].',
    CrmMailThread:
        'usecases/crm/mail-threads.ts lists the conversations of the mailboxes a member is named on (equality on ' +
        'tenantId, a connection join and a view, ORDER BY lastMessageAt DESC, id DESC, take 101), served by ' +
        '[tenantId, connectionId, lastMessageAt], with [tenantId, assigneeUserId] for "mine"; mail-sync.ts reads a ' +
        'page\'s threads by the unique [tenantId, connectionId, providerThreadId], at most 100 per page.',
    CrmMailMessage:
        'usecases/crm/mail-threads.ts reads one conversation\'s messages (equality on tenantId and threadId, ORDER ' +
        'BY sentAt, id, take 201), served by [tenantId, threadId, sentAt]; mail-sync.ts deduplicates a page by the ' +
        'unique [tenantId, connectionId, providerMessageId], at most 100 per page.',
    CrmMailReply:
        'usecases/crm/mail-replies.ts reads one conversation\'s replies (equality on tenantId and threadId, ORDER BY ' +
        'createdAt DESC, id DESC, take 51), served by [tenantId, threadId, createdAt]; a mailbox\'s sent replies ' +
        'awaiting delivery (equality on tenantId, connectionId and status, take 50), served by ' +
        '[tenantId, connectionId, status]; a command by the unique [tenantId, commandId].',
    CrmChannelFixtureMessage:
        'usecases/crm/mail-sync.ts reads the synthetic mailbox of one connection (equality on tenantId and ' +
        'connectionId, seq after the cursor, ORDER BY seq, take one page), served by the unique ' +
        '[tenantId, connectionId, seq].',
    CrmCalendarEvent:
        'usecases/crm/calendar-sync.ts reads one calendar\'s busy times over a range (equality on tenantId and ' +
        'connectionId, live rows, a start before the range end, ORDER BY startsAt, take 5001), served by ' +
        '[tenantId, connectionId, startsAt]; a page\'s events by the unique [tenantId, connectionId, providerEventId], ' +
        'at most 100 per page.',
    CrmBookingSchedule:
        'usecases/crm/booking-schedules.ts lists a workspace\'s schedules (equality on tenantId, active ones unless a ' +
        'manager asks, ORDER BY status, createdAt, take 200, at most 50 by a creation limit), served by ' +
        '[tenantId, status, createdAt].',
    CrmBooking:
        'usecases/crm/booking-schedules.ts reads a host\'s taking bookings over a range (equality on tenantId and ' +
        'hostUserId, a status list, the blocked range overlapping, take 5001), served by [tenantId, hostUserId, ' +
        'startsAt] and the no-overlap exclusion\'s GiST index; usecases/crm/bookings.ts lists the bookings a member ' +
        'may see (equality on tenantId, a start from a time, optional schedule, person, host or status, ORDER BY ' +
        'startsAt, id, take 201), served by [tenantId, scheduleId, startsAt], [tenantId, hostUserId, startsAt], ' +
        '[tenantId, personId] and [tenantId, status, startsAt]; a command by the unique [tenantId, commandId].',
    CrmMarketingList:
        'usecases/crm/marketing-lists.ts lists a workspace\'s marketing lists (equality on tenantId and status, ' +
        'ORDER BY updatedAt DESC, id DESC, take 101, keyset by id), served by [tenantId, status, updatedAt].',
    CrmListSubscription:
        'usecases/crm/marketing-lists.ts lists one list\'s members (equality on tenantId, listId and status, ORDER BY ' +
        'subscribedAt DESC, id DESC, take 101) and usecases/crm/marketing-audience.ts reads one list\'s active members ' +
        '(equality on tenantId, listId and status, ORDER BY subscribedAt, id, take 5001), both served by ' +
        '[tenantId, listId, status, subscribedAt]; a person\'s subscriptions (import reversal) by [tenantId, personId]; ' +
        'an active pair by the partial unique [tenantId, listId, personId].',
    CrmSegment:
        'usecases/crm/marketing-segments.ts lists one list\'s segments (equality on tenantId, listId and status, ' +
        'ORDER BY segmentLabel, take 100), served by [tenantId, listId, status].',
    CrmSuppression:
        'usecases/crm/marketing-suppressions.ts lists a workspace\'s suppressions (equality on tenantId, optional kind, ' +
        'ORDER BY occurredAt DESC, id DESC, take 101), served by [tenantId, occurredAt]; the latest fact per address is ' +
        'read by DISTINCT ON over [tenantId, channel, contactHash, occurredAt].',
    CrmCampaign:
        'usecases/crm/marketing-campaigns.ts lists a workspace\'s campaigns (equality on tenantId and status, optional ' +
        'listId, ORDER BY updatedAt DESC, id DESC, take 101), served by [tenantId, status, updatedAt] and ' +
        '[tenantId, listId].',
    CrmCampaignRevision:
        'usecases/crm/campaign-decisions.ts lists one campaign\'s revisions (equality on tenantId and campaignId, ' +
        'ORDER BY revisionNumber DESC, take 100), served by the unique [tenantId, campaignId, revisionNumber].',
    CrmCampaignDecision:
        'usecases/crm/campaign-decisions.ts lists one campaign\'s decisions (equality on tenantId and campaignId, ' +
        'ORDER BY decisionNumber DESC, take 200), served by the unique [tenantId, campaignId, decisionNumber].',
    CrmCampaignTestSend:
        'usecases/crm/campaign-decisions.ts reads one revision\'s test sends (equality on tenantId, campaignId and ' +
        'revisionId, ORDER BY sentAt DESC, id DESC, take 50: a handful per revision), served by ' +
        '[tenantId, campaignId, revisionId].',
    CrmCampaignRecipient:
        'usecases/crm/campaign-decisions.ts pages one campaign\'s eligible recipients (equality on tenantId, ' +
        'campaignId and decision, position after a cursor, ORDER BY position, take 101), served by ' +
        '[tenantId, campaignId, decision, position].',
    CrmCampaignDelivery:
        'usecases/crm/campaign-dispatch.ts reads one campaign\'s claimed, unsettled deliveries oldest first (equality ' +
        'on tenantId, campaignId and status SUBMITTING, ORDER BY claimedAt, id, take one batch), served by ' +
        '[tenantId, campaignId, status]; one recipient\'s delivery by the unique [tenantId, recipientId].',
    CrmMarketingSinkEntry:
        'usecases/crm/marketing-sink.ts reads the sink\'s entries after a sequence number in order (equality on ' +
        'tenantId, sequence after the cursor, ORDER BY sequence, take one page), served by the unique ' +
        '[tenantId, sequence]; the facts it already holds by the unique [tenantId, originKind, originFactId].',
    CrmMarketingSinkMessage:
        'usecases/crm/marketing-sink.ts checks that the messages an event report names exist (equality on tenantId, ' +
        'id IN the named ids, take that many), served by the primary key; one delivery\'s message by the unique ' +
        '[tenantId, deliveryKey].',
    CrmChannelFixtureEvent:
        'usecases/crm/calendar-sync.ts reads the synthetic calendar of one connection (equality on tenantId and ' +
        'connectionId, seq after the cursor, ORDER BY seq, take one page), served by the unique ' +
        '[tenantId, connectionId, seq].',
    CrmAccountingCustomerLink:
        'usecases/crm/accounting-links.ts lists one connection\'s links (equality on tenantId, connectionId and ' +
        'state, keyset paged by linkedAt and id, take 101), served by [tenantId, connectionId, state]; one account\'s ' +
        'link is read through the partial unique effective index and [tenantId, accountId], a replayed command by the ' +
        'unique [tenantId, commandId].',
    CrmAccountingItemLink:
        'usecases/crm/accounting-links.ts lists one connection\'s item links (equality on tenantId, connectionId and ' +
        'state, keyset paged by linkedAt and id, take 101), served by [tenantId, connectionId, state]; one product\'s ' +
        'link is read through the partial unique effective index and [tenantId, productId], a replayed command by the ' +
        'unique [tenantId, commandId].',
    CrmInvoiceIntentEvent:
        'usecases/crm/invoice-intents.ts reads one entry\'s history in order (equality on tenantId and intentId, ORDER ' +
        'BY toVersion, take 500), served by the unique [tenantId, intentId, toVersion]; a replayed command is read by ' +
        'the unique [tenantId, commandId].',
    CrmSalesOrder:
        'usecases/crm/orders.ts lists the orders a person may see newest first (equality on tenantId and optional ' +
        'status, deal or revision, ORDER BY createdAt DESC, id DESC, keyset paged, take 101), served by [tenantId, ' +
        'createdAt] and, with a status, [tenantId, status, createdAt]; a revision\'s live order is read through ' +
        '[tenantId, revisionId] and the partial unique live-revision index, a replayed opening by the unique ' +
        '[tenantId, createKey] and the next number by the unique [tenantId, orderNumber].',
    CrmSalesOrderLine:
        'usecases/crm/orders.ts reads one order\'s lines in order (equality on tenantId and orderId, ORDER BY ' +
        'position, take 100), served by the unique [tenantId, orderId, position].',
    CrmSalesOrderEvent:
        'usecases/crm/orders.ts reads one order\'s history in order (equality on tenantId and orderId, ORDER BY ' +
        'toVersion, take 200), served by the unique [tenantId, orderId, toVersion]; a replayed command is read by ' +
        'the unique [tenantId, commandId].',
    CrmStockConnection:
        'usecases/crm/stock-connections.ts lists a workspace\'s stock connections (equality on tenantId, ORDER BY ' +
        'connectionLabel, take 20, at most 20 exist), served by [tenantId, createdAt] and the unique [tenantId, ' +
        'connectionLabelKey]; the one in use is read by the partial unique one-in-use index.',
    CrmStockItemLink:
        'usecases/crm/stock-links.ts lists a connection\'s effective links (equality on tenantId, connectionId and ' +
        'state, ORDER BY linkedAt DESC, id DESC, take 101) and reads the links of a page of items or an order\'s ' +
        'products (take 200), served by [tenantId, connectionId, state] and [tenantId, productId]; a replay by the ' +
        'unique [tenantId, commandId].',
    CrmStockMovement:
        'usecases/crm/stock-fulfilment.ts and stock-mirror.ts read one order\'s movements (equality on tenantId and ' +
        'orderId, ORDER BY readAt DESC, take 51, or its applied delivery references, take 1000), served by ' +
        '[tenantId, orderId, readAt]; a source id by the unique [tenantId, connectionId, sourceId].',
    CrmStockFixtureBalance:
        'usecases/crm/stock-connections.ts reads the synthetic provider\'s balances of a page of items (equality on ' +
        'tenantId, connectionId and externalItemId, take at most 5000), served by [tenantId, connectionId, ' +
        'externalItemId].',
    CrmStockFixtureMovement:
        'usecases/crm/stock-connections.ts reads the synthetic provider\'s feed in order (equality on tenantId and ' +
        'connectionId, seq after the cursor, ORDER BY seq, take 50), served by the unique [tenantId, connectionId, seq].',
    CrmAutomationRuleRevision:
        'usecases/crm/automation-rules.ts reads one rule\'s revisions newest first (equality on tenantId and ' +
        'automationRuleId, ORDER BY revision DESC, take 50) and usecases/crm/automation-sweep.ts the revisions of ' +
        'at most 21 rules, served by the unique [tenantId, automationRuleId, revision].',
    CrmAutomationRun:
        'usecases/crm/automation-rules.ts reads one rule\'s sweeps newest first (equality on tenantId and ' +
        'automationRuleId, ORDER BY startedAt DESC, take 20), served by [tenantId, automationRuleId, startedAt].',
    CrmAutomationFiring:
        'usecases/crm/automation-rules.ts reads one rule\'s follow-ups newest first (equality on tenantId and ' +
        'automationRuleId, ORDER BY createdAt DESC, take 50), served by [tenantId, automationRuleId, createdAt]; a ' +
        'page of deals\' periods by the unique [tenantId, automationRuleId, dealId, idleSince].',
    CrmRuleTemplateApplication:
        'usecases/crm/rule-template-apply.ts reads one template\'s applications in a workspace newest first (equality ' +
        'on tenantId and templateId, ORDER BY sequence DESC, take 50), served by the unique [tenantId, templateId, ' +
        'sequence], and the latest of each template by id (take at most the templates listed).',
    CrmDeliveryNoteTemplate:
        'usecases/crm/delivery-note-templates.ts lists a workspace\'s templates, every one or the live ones (equality ' +
        'on tenantId, ORDER BY templateLabelKey, id, take 50, at most 50 exist), served by the unique [tenantId, ' +
        'templateLabelKey].',
    CrmDeliveryNoteTemplateVersion:
        'usecases/crm/delivery-note-templates.ts reads one template\'s versions newest first (equality on tenantId and ' +
        'templateId, ORDER BY versionNumber DESC, take 50) and the latest version of each listed template (take one ' +
        'per template), served by the unique [tenantId, templateId, versionNumber].',
    CrmDeliveryNote:
        'usecases/crm/delivery-note-views.ts reads one order\'s delivery notes oldest first (equality on tenantId and ' +
        'orderId, ORDER BY noteNumber, take 100), served by [tenantId, orderId, issuedAt]; a movement\'s note by the ' +
        'unique [tenantId, movementId], a replay by the unique [tenantId, commandId].',
    CrmQuotePresentation:
        'usecases/crm/quote-presentations.ts reads one revision\'s presentation log newest first (equality on ' +
        'tenantId and revisionId, ORDER BY presentedAt DESC, take 200), served by [tenantId, revisionId, ' +
        'presentedAt]; a replayed command is read by the unique [tenantId, commandId].',
    CrmQuoteDecision:
        'usecases/crm/quote-decisions.ts reads one revision\'s decisions in order (equality on tenantId and ' +
        'revisionId, ORDER BY decisionNumber, take 200), served by the unique [tenantId, revisionId, ' +
        'decisionNumber]; a replayed command is read by the unique [tenantId, commandId].',
    CrmQuoteRevision:
        'usecases/crm/quotes.ts reads one quote\'s revisions newest first (equality on tenantId and quoteId, ' +
        'ORDER BY revisionNumber DESC, take 200), served by the unique [tenantId, quoteId, revisionNumber]; ' +
        'the quote list reads each quote\'s latest revision by that same key, and a replayed command by the ' +
        'unique [tenantId, commandId].',
    CrmImportAlias:
        'An import looks its source rows up by the unique [tenantId, kind, sourceCode, rowKey], in chunks of ' +
        'a thousand keys; a reversal and the changed-record check read a record\'s aliases by ' +
        '[tenantId, accountId] or [tenantId, personId], each its own index.',
    CrmIdentifier:
        'An account profile reads its identifiers by [tenantId, accountId], take 10 (the cap an account ' +
        'carries), served by the unique [tenantId, accountId, kind, jurisdiction, value]; the lead ' +
        'suggestions look a verified value up by [tenantId, kind, jurisdiction, value], its own index.',
    CrmAccountPerson:
        'An account profile reads its people by [tenantId, accountId] (the unique [tenantId, accountId, ' +
        'personId] leads it) and a person profile its accounts by [tenantId, personId], its own index; ' +
        'each take 50, sorted by createdAt over that bounded set.',
    ModuleOutboxEvent:
        'The module outbox dispatcher (Inflect Business P02.3b) reads across workspaces, never one tenant\'s ' +
        'list: published-and-unconsumed rows by publishedAt (the [publishedAt, heldBackAt, createdAt] index ' +
        'leads it, take 1,000) and consumed rows past retention by id, take 1,000. No page lists events.',
    TenantModuleOptOut:
        'The module access reader and the organization\'s module settings (Inflect Business P02.1) read the ' +
        'opt-outs of a known set of workspaces by tenantId IN (...), optionally narrowed by module, take ' +
        'workspaces x modules; the unique [tenantId, module] index leads every read, and nothing is sorted.',
    Nis2ExternalEvaluationRun:
        'listNis2ExternalHistory (#6289) reads each external assessment\'s latest finished run, take 50, ' +
        'ordered by [assessmentId, createdAt]; the [tenantId, assessmentId, createdAt] index leads the read.',
    Nis2ExternalEvaluationItem:
        'getNis2ExternalEvaluation (#6288) reads one run\'s items by [tenantId, runId], take 200 ' +
        '(one per gap question); the [tenantId, runId] index leads the read, and the order is applied in memory.',
    Nis2ExternalAssessmentChunk:
        "The embedding pass (#6288) pages one file's or one assessment's passages by id, take 200; " +
        'the [tenantId, fileId] index leads every read, and an assessment holds at most 500 files.',
    ArchiveImport:
        "listEvidenceImports reads one person's imports by [tenantId, startedByUserId, createdAt], the unfinished and the last 20 ended; that index leads " +
        'the read. The daily sweep reads by status or endedAt, each its own index. Rows are deleted a month after they end.',
    StoredUpload:
        "The one list read is listStoredUploads: one person's uploads by [tenantId, uploadedByUserId], take 50, ordered by " +
        'createdAt; the [tenantId, uploadedByUserId, status] index leads the read, and rows are deleted a month after they end.',
    Nis2ExternalAssessmentFile:
        "The spreadsheet's evidence index (#6290) reads one assessment's files by [tenantId, assessmentId], " +
        'take 500, ordered by createdAt; the [tenantId, assessmentId] index leads the read, and the order ' +
        'sorts at most 500 rows.',
    // #6044 — the External auditors pane lists the tenant's grants.
    ExternalAuditorGrant:
        'The one list read is listExternalAuditors: filter tenantId alone, ordered by ' +
        'createdAt, take 200. A tenant holds a handful of outside auditors; @@index([tenantId, ' +
        'expiresAt]) serves the tenant filter leading-column and the sort is over that small set.',
    // #5004 — the harness register read asks which of a page of agents has a
    // profile in force.
    AgentProfile:
        'The one list read is readHarnessRegisterForScanner: filter (tenantId, agentId IN ' +
        'the page, currentApprovedVersion not null), bounded by the page. @@unique([tenantId, ' +
        'agentId]) serves it leading-column, and holds at most one row per agent, so the ' +
        'version predicate filters a set no larger than the page.',
    // #4568 — the kill switch's only read is "every live sandbox of this
    // tenant", which `@@index([tenantId, openedAt])` serves leading-column.
    OpenShellSandboxLease:
        'The one list read is listOpenSandboxLeases: filter (tenantId), order by ' +
        'openedAt ascending, which is exactly the (tenantId, openedAt) index the ' +
        'model carries — leading column and sort both. The only other read is by ' +
        'sandboxId, served by its unique index. There is no third shape: the table ' +
        'holds one row per LIVE sandbox, so it is small by construction rather than ' +
        'by a retention sweep.',
    // #3744 — the two reads in `a2a-reply-delivery.ts` are both covered by
    // indexes the table already carries, so no composite is added for them.
    PeerAgentReplyDelivery:
        'claimPeerRepliesForRun does exactly two findMany calls on this table, ' +
        'and neither needs a new index. The pending-decision lookup filters ' +
        '(tenantId, messageId IN …), which is the unique ' +
        '(tenantId, messageId) — the index that also enforces one decision per ' +
        'reply. Any per-run read is (tenantId, runId, outcome), which leads with ' +
        'tenantId. There is no list SURFACE on this table at all: it is a ledger ' +
        'read by the delivery decision and by tests, never paged in a UI, so ' +
        'there is no filter+sort shape for a composite to serve.',
    // #3861 — both host-consumer lists filter on tenantId and sort on a
    // column whose composite index leads with tenantId.
    HostConsumer:
        'listHostConsumers filters by tenantId alone and sorts by createdAt, ' +
        'bounded at 200 — a tenant holds a handful of these, not a feed.',
    HostConsumerKillSwitch:
        'listHostConsumerKills filters by tenantId (optionally plus ' +
        'hostConsumerId) and sorts by engagedAt, which @@index([tenantId, ' +
        'engagedAt]) leads; the per-consumer form is served by ' +
        '@@index([tenantId, hostConsumerId, liftedAt]).',
    // Step #3317 — the retention sweep reads every swept tenant's windows in ONE
    // query, hoisted out of the tenant loop because `query-shape-guardrails`
    // Layer D1 refuses a Prisma read inside one.
    //
    // `where: { tenantId: { in: tenantIds } }` and nothing else. `tenantId` is
    // `@unique` on this model, so the IN list is a lookup against that unique
    // index — one row per entry, no sort, no range. A composite would have
    // nothing to add to a unique index on the only column in the predicate.
    //
    // Worth stating because the model is a SETTINGS table and the instinct is
    // that settings are read one at a time: here the whole point of the shape is
    // that they are not.
    TenantSecuritySettings:
        'Retention sweep reads one column set for N tenants via tenantId IN; tenantId is '
        + '@unique so that is a unique-index lookup with no sort and no range scan.',
    // Step 6c — the model's verdict on one resolution.
    //
    // ONE findMany, in `legacy-reviewer-actions.ts::listReconciliationQueue`:
    // `tenantId` plus `resolutionId: { in: [...] }` for the page's rows, sorted
    // by `createdAt` descending to take the newest revision per resolution.
    //
    // The SELECTIVE predicate is served by the existing
    // `@@unique([resolutionId, modelRevision])`, which leads on `resolutionId` —
    // so the `IN` list is an index scan over a bounded page, not a tenant-wide
    // sweep. A `[tenantId, resolutionId, createdAt]` composite would duplicate
    // that for no gain.
    //
    // The sort needs no index BY CONSTRUCTION, which is the part worth writing
    // down: the model is one row per `(resolutionId, modelRevision)` and
    // revisions change by reviewed pull request, so the rows being ordered per
    // resolution are a handful — one today. If a deployment ever accumulates
    // many revisions, this entry is the thing to revisit.
    LegacyMatchVerdict:
        'Selective predicate served by @@unique([resolutionId, modelRevision]); the sort is over one row per revision.',

    // #2861 — the external writes a human approved and the dispatch has not sent.
    //
    // ONE findMany, in `external-write-dispatch.ts`: it filters by `tenantId`
    // plus `outcome: 'PENDING'` and sorts by `attemptedAt`, bounded by
    // `DISPATCH_BATCH_LIMIT`. The existing `@@index([tenantId, outcome])` is
    // tenant-leading and covers BOTH equality columns, which is the whole filter.
    //
    // The sort is deliberately NOT given an index of its own. `PENDING` is a
    // transient state by construction — the pass runs every ten minutes and
    // settles every row it reads — so the rows left to sort are a handful, and a
    // third column on this composite would be a wider B-tree written on every
    // external write to order a set small enough that the planner sorts it in
    // memory. Same reasoning `AgentProposal` records for the `guardVerdict`
    // index it does not carry.
    ExternalWriteJournal:
        'filters (tenantId, outcome) — exactly the existing tenant-leading '
        + '@@index([tenantId, outcome]) — and sorts a transient, bounded PENDING set.',

    // #2861 — which READ captures prior state before a given external WRITE.
    //
    // ONE findMany, in `external-prior-state-read.ts::listPriorStateReads`: it
    // filters by `tenantId` plus a `startsWith` on `writeToolName` (the
    // connection prefix) and sorts by `writeToolName`. The unique index
    // `(tenantId, writeToolName)` is tenant-leading and covers the filter, the
    // prefix scan and the sort in one traversal, so a curated composite would be
    // the same index under another name.
    //
    // The dispatch's own read is a findFirst on the same unique pair, which is a
    // point lookup rather than a list query and is not what this layer triages.
    ExternalToolPriorStateRead:
        'tenantId-leading unique (tenantId, writeToolName) covers the one findMany: filter, prefix scan and sort',
    // #2860 — a tenant's saved arguments for an external tool.
    //
    // ONE findMany, in `external-tool-parameters.ts`: filters by `tenantId`,
    // optionally plus `toolName`, and sorts by `toolName` then `label`. The
    // unique index `(tenantId, toolName, label)` is tenant-leading and covers
    // the filter AND the sort in one traversal, so a curated composite would be
    // a second B-tree over the same three columns in the same order.
    ExternalToolParameterSet:
        "@@unique([tenantId, toolName, label]) is tenant-leading and serves both the filter and the sort",
    // #3051 step 5b — the four-eyes signatures on a bounded-template edit.
    //
    // TWO findManys, both in `external-tool-parameters.ts`. The listing reads
    // (tenantId, parameterSetId IN […]) for the sets that have a pending edit;
    // `readOne` reads (tenantId, parameterSetId, revision, pendingHash) for one
    // set. Both are covered by the tenant-leading @@index([tenantId,
    // parameterSetId, revision]) — the first on its two-column prefix, the
    // second on all three plus a residual equality the planner filters.
    //
    // No curated composite, and `pendingHash` is deliberately not indexed: the
    // row count per (set, revision) is bounded by the number of ADMINS who sign
    // one edit — two, by the rule the table exists to enforce — so the residual
    // filter runs over a handful of rows. An index on a 64-character digest to
    // order a two-row set would be a wider B-tree written on every signature
    // for nothing. Both reads are bounded by SIGNATURE_READ_LIMIT.
    //
    // The `createdAt asc` sort is for the operator's benefit (who signed first)
    // and gets no index of its own for the same reason the rows are few.
    ExternalToolParameterSetApproval:
        "Both findManys filter (tenantId, parameterSetId[, revision]) — exactly the tenant-leading @@index([tenantId, parameterSetId, revision]) — over a set bounded by the number of humans who may sign one revision (two); bounded take ≤ 500.",
    // #2713 — the JML joiner's department→security-group entitlement map.
    //
    // ONE findMany, in `identity-joiner-run.ts`'s entitlement loader: filters by
    // `tenantId` ALONE, selects two columns, no sort, no additional predicate.
    // `@@index([tenantId])` covers it completely, so a curated composite would
    // be a second B-tree over a column already indexed.
    //
    // The bound is structural rather than a guessed number: `@@unique([tenantId,
    // department])` means the row count is the tenant's DISTINCT DEPARTMENT
    // COUNT — an org-chart-sized set a human types into an admin form, not a
    // volume that grows with usage. There is no arrangement of this table that
    // makes the list query expensive.
    IdentityDepartmentGroupRule:
        'Filtered by tenantId alone with no sort, and @@unique([tenantId, department]) caps the row count at the tenant\'s distinct department count — a human-maintained set, not a usage-growing one. @@index([tenantId]) is sufficient.',
    // #2715 — the JML joiner's pre-hire surface.
    //
    // One findMany, listing PENDING rows for a tenant: filters (tenantId,
    // status) and orders by startDate. @@index([tenantId]) carries the
    // selective half, and the bound is structural — a tenant's pre-hires are
    // the people starting in the near future who have no mailbox yet, a set
    // that DRAINS as each one reconciles. It cannot accumulate the way an
    // event or execution table does.
    PreHire:
        'Filtered by (tenantId, status) and ordered by startDate over a set that drains as each row reconciles to an Employee — never an accumulating table. @@index([tenantId]) is sufficient.',
    // ASI08 run caps — `proposedItemsSoFar` counts what a run has already
    // proposed, so a resumed segment cannot restart the PROPOSALS budget at zero
    // and hand one run a fresh cap per human checkpoint.
    //
    // Filters (tenantId, runId) then narrows on kind + status with NO sort, and
    // is bounded by `take: ENGINE_RUN_CAPS.STEPS` — a run cannot execute more
    // steps than the engine's own ceiling, which is the tightest honest bound
    // rather than a round number. The tenantId-leading @@index([tenantId, runId])
    // serves the selective half; kind and status discriminate within ONE run's
    // steps, which is at most that ceiling, so a composite would index a set the
    // planner has already reduced to tens of rows.
    WorkflowStep:
        'proposedItemsSoFar filters (tenantId, runId) + kind/status with no sort — covered by @@index([tenantId, runId]); bounded take = ENGINE_RUN_CAPS.STEPS, and the residual is one run\'s steps.',
    AgentBehaviourWindow:
        'Every read filters (tenantId, agentId) and either orders by windowStart desc (the operator surface, take ≤ 48) or ranges on it (the baseline load the MCP tool boundary makes once per active window, take ≤ 169) — covered exactly by the tenant-leading @@unique([tenantId, agentId, windowStart]), which is also the ON CONFLICT target of the per-call upsert and so cannot be dropped as merely a read optimisation. It sits HERE rather than in LIST_QUERY_INDEXES because that layer matches @@index blocks only, and adding a duplicate @@index over the same three columns would put a second B-tree on a table written once per tool call to satisfy a matcher.',
    AgentBehaviourBaseline:
        'Three tenant-leading reads. The nightly agent-fingerprint pass reads the day\'s already-scored rows by (tenantId, day, agentId IN the active agents), served by the @@unique([tenantId, agentId, day]) and @@index([tenantId, day]), bounded take = the active-agent count; and the baseline by (tenantId, agentId IN the agents to score, inBaseline, day in the 90-day look-back), served by @@index([tenantId, day]) as a range, drained in DRAIN_PAGE_SIZE pages over at most one row per agent per active day. inBaseline is a boolean residual on a set the day range has already bounded. The operator panel (agent-behaviour-fingerprint-read) reads one agent\'s scored days by (tenantId, agentId) ORDER BY day DESC, take = FINGERPRINT_PANEL_DAYS (30) — the @@unique([tenantId, agentId, day]) read backwards; the reports tab reads the newest scored day by tenantId ORDER BY day DESC take 1 off @@index([tenantId, day]).',
    AgentBehaviourAnomaly:
        'Two tenant-leading reads, both from agent-behaviour-fingerprint-read. The agent panel filters (tenantId, agentId) ORDER BY day DESC, take = FINGERPRINT_PANEL_ANOMALIES — the @@unique([tenantId, agentId, day]) read backwards, with at most one row per agent per day so the id tie-break sorts nothing; the reports tab ranges (tenantId, day >= since) ORDER BY day DESC, take = FINGERPRINT_REPORT_LIMIT + 1, served by @@index([tenantId, day]). Neither shape needs a composite the two existing indexes do not already give.',
    AgentProposalApproval: 'approveAgentProposal reads the signatures on ONE proposal by (tenantId, proposalId) plus a small outcome equality — covered by @@index([tenantId, proposalId]), which the @@unique([tenantId, proposalId, approverUserId]) four-eyes index also serves as a prefix of; bounded take \u2264 32 and, in practice, by requiredApprovals.',
    AiSystemRequirementLink: 'computeAgentRiskCoverage reads the agent\'s own scope by (tenantId, aiSystemId, requirementId IN [ten ASI rows]) \u2014 covered by @@index([tenantId, aiSystemId]); bounded by the framework\'s requirement count, not by tenant data.',
    AuditChecklistItem: 'updateAudit prefetches the touched checklist rows by (id IN […], tenantId) for FAIL-transition detection — a PK IN lookup + RLS-bound tenantId; @@index([tenantId, auditId]) is more than sufficient; bounded by the request payload size.',
    AuditOutbox:
        'The drain (audit-outbox-flush) is the only findMany, and it is deliberately NOT tenant-leading: the platform-wide pass filters (status, nextAttemptAt <= now, attempts < max) so that ONE query serves every tenant, and that is covered exactly by @@index([status, nextAttemptAt]). An operator re-running a single tenant adds tenantId, served by @@index([tenantId, status]). It sits HERE rather than in LIST_QUERY_INDEXES because that layer expects a tenant-leading composite, and a tenant-leading index would be the wrong shape for the drain: the queue is empty almost always, so the selective predicate is status, not tenant. The orderBy occurredAt asc sorts a set already reduced to PENDING-and-due and bounded by take = AUDIT_OUTBOX_FLUSH_LIMIT (200).',
    AuditPackItem: 'getPackByShareToken reads a pack\'s items by (tenantId, auditPackId) for the public share-page projection — covered by @@index([tenantId, auditPackId]); bounded take ≤2000.',
    AuditPackShareComment: 'listShareComments filters by (tenantId, auditPackId), orders by createdAt desc — covered by @@index([tenantId, auditPackId]); bounded take ≤500.',
    AuditPackShare: 'listPackShares filters by (tenantId, auditPackId), orders by createdAt desc — covered by @@index([tenantId, auditPackId]); bounded take ≤200.',
    AgentKillSwitch: 'listKillSwitches filters by tenantId (optionally + liftedAt IS NULL) and orders by engagedAt desc — served by @@index([tenantId, engagedAt]); the BOUNDARY read is a different query and has its own composite @@index([tenantId, agentId, liftedAt]); bounded take \u2264 500.',
    AgenticEvidenceArtefact:
        'Tenant-leading reads. The emitter looks one artefact up by the full identity @@unique([tenantId, controlId, kind, periodStart, agentId]) (NULLS NOT DISTINCT in the migration, #3700) — a point lookup, not a scan — and the withdrawal sweep filters (tenantId, status) with relation predicates on the control\'s deletedAt and the agent\'s status, which the planner resolves against each parent\'s own PK; @@index([tenantId, periodStart]) serves the assessor-facing "this period\'s artefacts" read and the integration-passport sweep\'s "newest passport week before this one" read (tenantId, kind, periodStart < week ORDER BY periodStart DESC); @@index([tenantId, agentId]) serves retirement\'s read of one agent\'s CURRENT artefacts whose period is still open. Row count is bounded by (target controls x kinds x periods — months, and ISO weeks for passports — plus, for the two per-agent kinds, x agents with records that month), so a status- or kind-leading composite would index a set already reduced by the tenant and agent prefixes.',
    AiDecisionLog:
        'The Art 12 artefact reads one period by (tenantId, createdAt >= start AND < end) ordered by createdAt asc — covered EXACTLY by the existing @@index([tenantId, createdAt]), which is the shape the range and the sort both want; bounded take = POPULATION_CAP. This is the model\'s first findMany in src/app-layer, which is why it appears here now rather than earlier.',
    AgentCircuitBreaker:
        'The governance pack reads every breaker for a tenant (state, trippedAt, close reason) '
        + 'with a bounded take and no sort \u2014 a tenantId-leading prefix of the '
        + '@@unique([tenantId, agentId]) the model already carries for its 1:1 relation. '
        + 'One row per agent, so the population is the register\u2019s size.',
    AgentKillSwitchDrill: 'The drill sweep and the evidence surface both read (tenantId, startedAt desc) \u2014 covered by @@index([tenantId, startedAt]), with @@index([tenantId, outcome]) for the "has any drill failed" alert query; one row per tenant per day, bounded take.',
    McpToolManifestPin: 'listToolManifests filters by tenantId alone and the row count is bounded by this build s tool catalogue (a dozen) — covered by the tenant-leading @@unique([tenantId, toolName]); bounded take ≤200. The boundary s own reads are point lookups on that same unique.',
    IdentityWriteJournal: 'listUnsettledWrites filters (tenantId, outcome PENDING, attemptedAt < cutoff) and orders by attemptedAt asc \u2014 covered by @@index([tenantId, outcome]) with @@index([tenantId, attemptedAt]) for the ordering; findRestorableState reads (tenantId, provider, externalUserId) via its own composite; bounded take \u2264 200.',
    IdentityAccountLink: 'reconcileIdentityAccountLinks reads existing links by (tenantId, connectedAccountId IN [...]) to tell a re-verify from a new link — served by the field-level @unique on connectedAccountId, with @@index([tenantId, employeeId]) covering the leaver-path lookup by worker; bounded take \u2264 10000 (MAX_EMPLOYEES). The #3051 step-5c target population terminated_employee_entra_account_ids adds a third shape \u2014 (tenantId, lastVerifiedAt >= cutoff, contradictedAt IS NULL) with relation predicates on the employee and the account \u2014 which the tenantId-leading @@index([tenantId, employeeId]) serves as a tenant scan over a table bounded by one tenant\u2019s linked accounts; bounded take = MAX_POPULATION_ROWS + 1.',
    TenantCalendarConsent: 'getConsentStates filters by tenantId alone and is bounded by the provider count (1) — covered by the tenantId-leading @@unique([tenantId, provider]).',
    UserCalendarConnection: 'listCalendarConnections filters by (tenantId, userId) and orders by provider — covered by the tenantId-leading @@unique([tenantId, userId, provider]); bounded take = the provider count (2). The push fan-out\'s (tenantId, provider, revokedAt) scan has its own composite.',
    UserCalendarEventMapping: 'The calendar push\'s MappingStore.list (#5937 step 2) filters by (tenantId, userId, provider) for one person\'s one connection — the leading three columns of @@index([tenantId, userId, provider, state]) and of the @@unique identity key; ordered by id only for a stable read; bounded take = MAPPING_READ_CAP.',
    Employee: 'listEmployees filters by tenantId (+status IN) — covered by @@index([tenantId, status]); bounded take = PERSONNEL_ROSTER_CAP + 1, and a count over the same filter only when that cap is passed. The #3051 step-5c target populations read (tenantId, status TERMINATED) with the same index, one of them adding hrisRecordId IS NOT NULL as an in-page filter; bounded take = MAX_POPULATION_ROWS + 1.',
    EvidenceReview: 'getLatestSubmitters (evidence review-gate SoD) filters by (tenantId, evidenceId IN […]) + action IN, orders by createdAt desc — covered by @@index([tenantId, evidenceId]); action is a small in-page filter; bounded by the evidenceId set (bulk cap ≤100).',
    EvidenceControlLink: 'listControlLinks filters by (tenantId, evidenceId) — covered by @@index([tenantId, evidenceId]); bounded by the single evidence row it lists links for.',
    EvidenceRiskLink: 'Risk evidence tab filters by (tenantId, riskId) — covered by @@index([tenantId, riskId]); bounded by take: 500.',
    EvidenceAssetLink: 'Asset evidence tab filters by (tenantId, assetId) — covered by @@index([tenantId, assetId]); bounded by take: 500.',
    EvidenceTag: 'Tag filter + option list read (tenantId, tag) — covered by @@index([tenantId, tag]); the distinct read is bounded by take: 500.',
    ConnectedIdentityAccount: 'personnel provider reads all accounts for a tenant (offboarded-access join) — covered by @@index([tenantId, status]); bounded take ≤10000.',
    Device: 'listDevices + device provider read by tenantId (+platform) — covered by @@index([tenantId, platform]); bounded take ≤10000.',
    TenantScimToken: 'leaver-access.ts reads the live tokens of a workspace by tenantId and their maker: covered by @@index([tenantId]), a handful of rows per workspace.',
    TenantDeviceToken: 'listDeviceTokens by tenantId — covered by @@index([tenantId]) / @@index([tenantId, revokedAt]); bounded take ≤200.',
    BackgroundCheck: 'listBackgroundChecks + training provider by tenantId (+status) — covered by @@index([tenantId, status]) / @@index([tenantId, employeeId]); bounded take ≤10000.',
    AccessReviewConnectedDecision: 'listConnectedDecisions + close by (tenantId, accessReviewId) — covered by @@index([tenantId, accessReviewId]); bounded take ≤5000.',
    AccessReviewAgentPack: 'getAgentReviewPacks + the agent close read one campaign\'s packs by (tenantId, accessReviewId) — covered by @@index([tenantId, accessReviewId]); bounded take ≤ MAX_AGENT_SUBJECTS + 1 (501). One pack per subject (@@unique([decisionId, tenantId])).',
    AccessReviewAgentNarrowing: 'getAgentReviewPacks + the agent close read one campaign\'s narrowings by (tenantId, accessReviewId) — covered by @@index([tenantId, accessReviewId, outcome]), whose outcome suffix also serves the PENDING count; bounded take ≤ MAX_AGENT_SUBJECTS × 50.',
    AccessReviewAgentSpendingWithdrawal: 'getAgentReviewPacks + the agent close + the evidence build read one campaign\'s proposed spending withdrawals by (tenantId, accessReviewId) — covered by @@index([tenantId, accessReviewId, outcome]), whose outcome suffix also serves the PENDING count; bounded take ≤ MAX_AGENT_SUBJECTS × SPENDING_RAILS.length (one per pack per rail, @@unique([packId, rail])).',
    AccessReviewDecisionSampleAudit: 'getAgentReviewPacks + the evidence build read one campaign\'s drawn sample by (tenantId, accessReviewId) — covered by @@index([tenantId, accessReviewId]); bounded take ≤ MAX_AGENT_SUBJECTS.',
    TrustCenterDocument: 'listTrustCenterDocuments by tenantId — covered by @@index([tenantId]) / @@index([tenantId, trustCenterId]); bounded take ≤200.',
    TrustCenterAccessRequest: 'listTrustCenterAccessRequests by tenantId (+status) — covered by @@index([tenantId, status]); bounded take ≤500.',
    InboundQuestionnaire: 'listQuestionnaires by tenantId (+status) — covered by @@index([tenantId, status]); bounded take ≤200.',
    InboundQuestionnaireItem: 'getQuestionnaireItems + autofill by (tenantId, questionnaireId/status) — covered by @@index([tenantId, questionnaireId]) / @@index([tenantId, status]); bounded.',
    QuestionnaireAnswerLibrary: 'library retrieval by tenantId — covered by @@index([tenantId]); bounded take ≤1000.',
    // EU AI Act registry — listAiSystems filters by tenantId (+ optional
    // riskTier / status), orders by riskTier then createdAt; covered by
    // @@index([tenantId, riskTier]) + @@index([tenantId, status]). Bounded
    // take ≤200.
    AiSystem:
        'listAiSystems filters by tenantId (+riskTier/status) — covered by @@index([tenantId, riskTier]) + @@index([tenantId, status]); bounded take ≤200.',
    // Agent register — listRegisteredAgents filters by tenantId (+ optional
    // status), soft-delete rail on deletedAt, orders by createdAt desc.
    RegisteredAgent:
        'listRegisteredAgents filters by (tenantId, deletedAt IS NULL, +status) and orders by createdAt desc — covered by @@index([tenantId, status]) + @@index([tenantId, deletedAt]) + @@index([tenantId, createdAt]); bounded take ≤200.',
    // Tool exposure — read per (tenantId, agentId) on every MCP invocation and
    // by the admin surface; there is no other shape.
    // Harness ingest (#3665) — both read per tenant with a bounded take.
    AgentHarnessScannerKey:
        'listHarnessScannerKeys, the harness tab\'s key card (getHarnessScannerKeysView, ordered by createdAt desc) and the scan ingest filter by tenantId (+ revokedAt IS NULL) only — a tenant trusts a handful of scanner keys, covered by the tenantId-leading @@unique([tenantId, keyFingerprint]) and @@index([tenantId, agentId]); bounded take ≤201.',
    // Probe runs (step 8a) — the two key registers, each read per tenant with a
    // bounded take, as the scanner keys are.
    AgentProberKey:
        'listAgentProberKeys (ordered by createdAt desc) and the probe-run ingest filter by tenantId (+ revokedAt IS NULL) only — a tenant trusts a handful of prober keys, covered by the tenantId-leading @@unique([tenantId, keyFingerprint]) and @@index([tenantId, agentId]); bounded take ≤201.',
    ProbeApproverKey:
        'listProbeApproverKeys (ordered by createdAt desc) filters by tenantId alone, and the ingest reads one row by (tenantId, keyFingerprint) — a tenant registers a handful of approver keys, covered by the tenantId-leading @@unique([tenantId, keyFingerprint]); bounded take ≤200.',
    // Audit workpapers (#3675) — listAuditWorkpapers filters by tenantId plus
    // an optional procedure/period/auditor equality and orders by createdAt desc.
    AuditWorkpaper:
        'listAuditWorkpapers filters by tenantId (+ optional procedureId/periodLabel or auditorAgentId equality) and orders by createdAt desc — covered by @@index([tenantId, procedureId, periodLabel]), @@index([tenantId, auditorAgentId]) and @@index([tenantId, createdAt]); the binding-sample read is (tenantId, procedureId, periodLabel) ordered by createdAt, the first composite\'s exact prefix; bounded take ≤200.',
    // A2A peers (#3673) — listPeerAgents filters by tenantId alone and orders
    // by createdAt; a tenant registers a handful of partners.
    // A2A messaging (#3679). Both read per (tenant, peer) with a bounded take.
    PeerAgentMessage:
        'listPeerMessages reads by (tenantId, peerId) ordered by createdAt desc — the tenantId-leading prefix of @@index([tenantId, peerId, direction, createdAt]); the quota count adds direction and createdAt to the same index; run and journal reads use @@index([tenantId, runId]) / @@index([tenantId, journalId]); bounded take ≤200.',
    // A2A push notifications (#6123). The subscription is read per run; the
    // outbox is swept across tenants by what is due.
    A2aPushSubscription:
        'listA2aPushConfigs reads one run\'s subscription by (tenantId, peerId, runId) — the tenantId-leading @@unique([tenantId, runId]) is exact on the run, and a run has at most one; take 1. The peer-retirement read uses @@index([tenantId, peerId]).',
    A2aPushDelivery:
        'deliverDueA2aPushes reads the due rows ACROSS tenants (the system sweep) by deliveredAt IS NULL, failedAt IS NULL, nextAttemptAt <= now ordered by nextAttemptAt — @@index([deliveredAt, failedAt, nextAttemptAt]); the prune reads settled rows older than a week, bounded take 1000; a subscription\'s deliveries by @@index([tenantId, subscriptionId, createdAt]); bounded take ≤200.',
    // Agent 365 message reply outbox (#6341): swept across tenants by what is due.
    Agent365MessageReply:
        'sendDueAgent365Replies reads the due rows ACROSS tenants (the system sweep) by status = PENDING and nextAttemptAt <= now ordered by nextAttemptAt — @@index([status, nextAttemptAt]); an operator re-run adds tenantId — @@index([tenantId, status, nextAttemptAt]); bounded take 50.',
    // A module's request for an agent's run (Islestone module 6.3c): swept across tenants by what is due.
    ModuleAgentRun:
        'deliverModuleAgentRunResults reads the due rows ACROSS tenants (the system sweep) by closedAt IS NULL and nextAttemptAt <= now ordered by nextAttemptAt — the partial index ModuleAgentRun_due (SQL, migration 20270220100000); the prune by closedAt — the partial ModuleAgentRun_closed; a module reads its own requests by (tenantId, id) — @@unique([tenantId, id]); bounded take 50 and 1000.',
    // A skill of a module paused in a workspace (Islestone module, H7).
    ModuleSkillPause:
        'every door reads what is paused here by tenantId and liftedAt IS NULL — @@index([tenantId, liftedAt]), bounded take 100; one skill by (tenantId, module, skill) among the open — the partial unique index ModuleSkillPause_open (SQL, migration 20270330100000); the count looks for a lift of the tenant\'s, a handful of rows.',
    // Agent 365 telemetry outbox (#6338): swept across tenants by what is due.
    Agent365TelemetryExport:
        'exportDueAgent365Telemetry reads the due rows ACROSS tenants (the system sweep) by status = PENDING and nextAttemptAt <= now ordered by nextAttemptAt — @@index([status, nextAttemptAt]); an operator re-run adds tenantId — @@index([tenantId, status, nextAttemptAt]); bounded take 50.',
    PeerAgentKillSwitch:
        'listPeerKills reads by (tenantId, peerId) ordered by engagedAt desc, and the per-message boundary read adds liftedAt IS NULL — both the tenantId-leading prefix of @@index([tenantId, peerId, liftedAt]); a peer is killed a handful of times, bounded take ≤100.',
    PeerAgentInboundCredential:
        'getPeerInboundCredential lists a peer\'s revoked credentials by (tenantId, peerId, revokedAt not null) ordered by revokedAt desc — @@index([tenantId, peerId, revokedAt]); the retirement cascade lists one agent\'s live credentials by (tenantId, receivingAgentId) — @@index([tenantId, receivingAgentId]); a peer holds a handful, bounded take ≤20 / cap+1.',
    // A2A peer invitations (#3752, owner decisions 2026-11-11).
    PeerInvitation:
        'listPeerInvitations reads by tenantId ordered by createdAt desc — the tenantId-leading prefix of @@index([tenantId, status, createdAt]); a tenant issues a handful, bounded take ≤50. The acceptance reads one row by @@unique([tenantId, codeHash]).',
    // The tenant's own A2A signing key (#3679, owner decision 2026-10-19).
    TenantA2aSigningKey:
        'getTenantA2aSigningKeys lists the retired keys by (tenantId, retiredAt not null) ordered by retiredAt desc — @@index([tenantId, retiredAt]); the receipt re-verification reads by (tenantId, fingerprint IN …) — @@unique([tenantId, fingerprint]); a tenant rotates rarely, bounded take ≤200.',
    // Client estates (#3678) — getHarnessEstateHealth lists a tenant's estates
    // by tenantId ordered by name; a portfolio is a handful.
    AgentHarnessEstate:
        'getHarnessEstateHealth filters by tenantId alone and orders by (name, id) — exactly the tenantId-leading @@unique([tenantId, name]); every other read is by (id, tenantId) or (tenantId, scannerAgentId | name), both unique keys; bounded take ≤51.',
    PeerAgent:
        'listPeerAgents filters by tenantId only and every other read is by (id, tenantId) or the tenantId-leading @@unique([tenantId, cardUrl]) — a tenant registers a handful of peers, covered by @@index([tenantId, status]); bounded take ≤200.',
    // Tenant-authored skills (#3680) — a workspace authors a handful of skills.
    TenantSkill:
        'listTenantSkillSummaries filters by tenantId alone and orders by name — exactly the tenantId-leading @@unique([tenantId, name]); every other read is by (id, tenantId); bounded take ≤200.',
    TenantSkillVersion:
        'read by (tenantId, skillId) ordered by version — exactly @@unique([tenantId, skillId, version]) — or by (tenantId, status) for the mount read and the approval budget check, covered by @@index([tenantId, status]); bounded take ≤500.',
    // Agent profiles (#4143) — one profile per agent, a handful of versions each.
    // Step 5c (#4166): the remote clean-up's reads.
    AgentProfileProvision:
        'the one list read is the clean-up\'s readRecordedAgents: every recorded agent of ONE tenant by (tenantId[, createdAt <= cutoff]) ordered by createdAt, bounded take 5000 — tenantId leads three indexes, and the rows are one per approved profile version per workspace.',
    ManagedAgentsCleanup:
        'a tenant\'s records by (tenantId[, connectionId, trigger, status]) — @@index([tenantId, status]) and @@index([tenantId, connectionId]) lead with tenantId; the data-lifecycle retry\'s one cross-tenant read is (status = OPEN) ordered by createdAt, served by @@index([status, createdAt]); every read is bounded.',
    AgentProfileVersion:
        'getAgentProfile reads one profile\'s versions by (tenantId, profileId) ordered by version desc — exactly @@unique([tenantId, profileId, version]); every other read is by (tenantId, profileId, version) or (tenantId, profileId, status), covered by the same unique and the partial uniques on status; bounded take ≤50.',
    // Spending authority (Agent Pay Phase 1) — at most one row per agent per rail.
    AgentSpendingAuthority:
        'every read is one agent\'s rows by (tenantId, agentId[, status]) ordered by rail — the leading columns of @@unique([tenantId, agentId, rail]); bounded take ≤ the three rails.',
    // Where an agent publishes its signing keys (Agent Pay 2.4) — at most one row per agent.
    AgentSigningDirectory:
        'the one list read is the daily check\'s: a tenant\'s rows by tenantId, keyset-paged on id in bounded pages — tenantId leads @@unique([tenantId, agentId]); every other read is one agent\'s row by (tenantId, agentId).',
    DiscoveredAgent:
        'the scan ingest reads discovered agents by (tenantId, discoveredId IN …) — exactly the @@unique([tenantId, discoveredId]), bounded by the report\'s agent count; the harness matrix\'s shadow list filters by tenantId and registeredAgentId IS NULL (or a deleted register row) and orders by lastSeenAt desc — covered by @@index([tenantId, registeredAgentId]) + @@index([tenantId, lastSeenAt]); the runs page\'s discovered-agent picker (#4472) filters by tenantId alone and orders by lastSeenAt desc, id — the same @@index([tenantId, lastSeenAt]); bounded take ≤201.',
    // Third-party application scans — read by (tenantId, applicationId IN …) and (tenantId, scanId IN …).
    DiscoveredThirdPartyApp:
        'the third-party application ingest reads the applications a report names by (tenantId, applicationId IN …) — exactly the @@unique([tenantId, applicationId]); no order; bounded take by the report\'s application count (≤5000).',
    ThirdPartyAppScanItem:
        'the Integrations tab reads the latest scans\' items by (tenantId, scanId IN …) ordered by scanId, appId — the leading columns of @@unique([tenantId, scanId, appId]); bounded take ≤15001 (three scans of at most 5000 applications, one past the cap).',
    // A probe run's targets and outcomes (active flavour, step 8b) — read one run at a time, or by finding reference.
    ProbeRunTarget:
        'the Probes tab\'s run detail reads one run\'s targets by (tenantId, runId) ordered by origin, id — the leading columns of @@unique([tenantId, runId, endpointDigest]); a run holds the handful of agents its scope named; bounded take ≤500.',
    ProbeRunOutcome:
        'the Probes tab\'s run detail reads one run\'s outcomes by (tenantId, runId) — @@index([tenantId, runId]), at most the catalogue times the targets, bounded take ≤1001; the inventory reads the latest raising outcome per open finding by (tenantId, sourceRef IN …, verdict) — @@index([tenantId, sourceRef]), bounded take by the references asked about.',
    // The auditor agent's narrative of a workpaper (#3749) — at most one per workpaper.
    AuditWorkpaperNarrative:
        'the period read\'s narrated flag and the capture read narratives by (tenantId, workpaperId IN …) — exactly the @@unique([tenantId, workpaperId]); no order; bounded take by the ids asked about (≤50 shown workpapers, ≤6 narratives an answer carries), one row per workpaper.',
    // A run's code artefacts (agent code execution, Step 3) — at most 10 files a call.
    AgentRunCodeArtefact:
        'the dedupe read and the run\'s list read by (tenantId, runId[, sha256 IN …]) ordered by createdAt — the @@index([tenantId, runId, createdAt]); bounded take (500); a run holds the files its calls left in /work/out, at most 10 a call.',
    // One agent's memories (agent memory, Step 1) — at most 500 live per agent.
    AgentMemory:
        'every read names (tenantId, agentId) and the live reads add supersededAt IS NULL and expiresAt > now, ordered by createdAt desc — the @@index([tenantId, agentId, supersededAt, expiresAt]) prefix; the dedupe read adds textDigest IN …, served by the partial unique (tenantId, agentId, textDigest) WHERE supersededAt IS NULL; the once-per-run read is a findFirst by (tenantId, sourceRunId) — @@index([tenantId, sourceRunId]); bounded take (≤501 recall, ≤501 a list, the ids or digests asked about); an agent holds at most 500 live memories, so the createdAt sort is over very few rows.',
    // A run's deferred tool calls (Step 2f, #5530) — a handful per run, one per proposal.
    WorkflowRunDeferral:
        'the runs list reads by (tenantId, runId IN …, status), the proposals page and the expiry heal by (tenantId, proposalId IN …, status) and the retirement cascade by (tenantId, status, run.agentId) — the first is the @@index([tenantId, runId]) prefix, the second the @@unique([tenantId, proposalId]); bounded take by the page or batch size; a run defers a handful of calls in its life, so status is a filter over very few rows.',
    // A review run's stored owner suggestion (#3728) — at most one per discovered agent.
    DiscoveredAgentAttribution:
        'the harness matrix\'s shadow list reads suggestions by (tenantId, discoveredAgentId IN …) and the intake and the capture by (tenantId, discoveredAgentId) — exactly the @@unique([tenantId, discoveredAgentId]); no order; bounded take by the shown shadow rows (≤200), one row per agent.',
    // Harness matrix (#3687) — read by (tenantId, scanId IN …[, discoveredAgentId IN …]).
    AgentEntraIdentity:
        'The harness ingest (Agent 365 Step 4) reads ACTIVE identities by [tenantId, state] and the reported ' +
        'object ids, take 2 per id; the [tenantId, state] index leads the read, and the object-id match narrows ' +
        'a set that holds at most one row per registered agent.',
    AgentHarnessScanItem:
        'the harness matrix reads scan items by (tenantId, scanId IN …) and (tenantId, scanId, discoveredAgentId IN …) only — the tenantId-leading prefix of @@unique([tenantId, scanId, discoveredAgentId]); bounded take ≤20001 (light) and by the displayed row count (heavy).',
    RegisteredAgentTool:
        'listGrantedToolNames and listAgentTools both filter by (tenantId, agentId) and nothing else — covered by @@index([tenantId, agentId]) with the tenantId-leading @@unique([tenantId, agentId, toolName]) behind it; bounded take ≤200.',
    // MCP agent proposals — listAgentProposals filters by tenantId (+ optional
    // status), orders by createdAt desc; fully covered by
    // @@index([tenantId, status, createdAt]). Bounded take ≤100.
    AgentProposal:
        'listAgentProposals filters by tenantId (+status), orders by createdAt — covered by @@index([tenantId, status, createdAt]); bounded take ≤100. listQuarantinedAgentProposals (the triage surface behind /admin/mcp/quarantine) is the same shape with status pinned to QUARANTINED and is covered by the same composite — two equality columns then the sort column — which is why no guardVerdict index ships with it. Nothing filters on guardVerdict today; the query that would (FLAGGED-but-queued rows, which the reviewer queue at /agent-proposals already lists but shows no guard signal for) is not written, and its index belongs in that diff. See the note on the @@index in agentic.prisma. The two ASI09 sweeps read this model too and neither needs a new registry entry: the expiry sweep is system-wide on (status, expiresAt) and has its own non-tenant-leading @@index for exactly that reason, and the sample-audit sweep filters (tenantId, status, reviewedAt) which the same tenant-leading composite serves. Both are bounded.',
    // Policy cards — read by the review-quality report to resolve which CARD a
    // proposal's pinned version belongs to. Filters by (tenantId, agentId IN …)
    // with no sort, over at most one row per agent.
    AgentPolicyCard:
        'computeAgentReviewQuality filters by tenantId + agentId IN (…) and does not sort — covered by the tenantId-leading @@unique([tenantId, agentId]); at most one row per agent and bounded take ≤5000.',
    // ASI09 sample audits — the reviewer queue filters (tenantId, outcome) and
    // orders by sampledAt asc; the disagreement rate groups by outcome over the
    // same key. Both are covered by @@index([tenantId, outcome, sampledAt]).
    AgentProposalSampleAudit:
        'listAgentProposalSampleAudits filters by (tenantId, outcome), orders by sampledAt — covered by @@index([tenantId, outcome, sampledAt]); bounded take ≤200. The sampler reads back by (proposalId, samplingEpoch) on the tenantId-leading @@unique([tenantId, proposalId]).',
    // Agent-action receipts — listReceipts filters by tenantId (+ optional
    // verified / toolName), orders by occurredAt desc; covered by
    // @@index([tenantId, occurredAt]) (tenantId is RLS-bound; verified/toolName
    // are small in-page filters). Bounded take ≤200 (default 100).
    AgentActionReceipt:
        'listReceipts filters by tenantId (+verified/toolName), orders by occurredAt — covered by @@index([tenantId, occurredAt]); bounded take ≤200.',
    WorkflowRun:
        'listWorkflowRuns filters by tenantId (+status), orders by startedAt — covered by @@index([tenantId, status, startedAt]); bounded take ≤50.',
    TenantFrameworkDelta:
        'listTenantFrameworkDeltas filters by tenantId (+status), orders by createdAt — covered by @@index([tenantId, status, createdAt]); bounded take ≤50.',
    Nis2GapAssignment:
        'listAssignments filters by tenantId + assessmentId — covered by @@index([tenantId, assessmentId]); at most 5 rows per run (one per respondent role).',
    // Vuln integration — listVulnerabilities filters by tenantId (+ optional
    // status / assetId), ordered by the related Cve.cvssScore. Covered by
    // @@index([tenantId, status]) + @@index([tenantId, assetId]) (status /
    // assetId are the leading filters under the RLS-bound tenantId); the
    // cross-table cvssScore sort is a small in-page sort. Bounded take ≤500.
    AssetVulnerability:
        'listVulnerabilities filters by tenantId (+status/assetId) — covered by @@index([tenantId, status]) / @@index([tenantId, assetId]); cvssScore sort is cross-table, bounded take ≤500.',
    // Scanner ingestion — listScannerRuns filters by tenantId (+optional
    // source), orders by ranAt; covered by @@index([tenantId, source, ranAt])
    // (+ [tenantId, scanType, ranAt]); the unfiltered case is a small in-page
    // sort on a per-tenant-bounded table. Bounded take ≤200.
    ScannerRun:
        'listScannerRuns filters by tenantId (+source), orders by ranAt — covered by @@index([tenantId, source, ranAt]) / @@index([tenantId, scanType, ranAt]); bounded take ≤200.',
    // Scanner ingestion — listScannerFindings ranks ids by tenantId (+status/
    // severity/assetId) and reads the rows by id, and the reconcile read
    // filters by (tenantId, scannerRunId, status); covered by
    // @@index([tenantId, status, severity]), @@index([tenantId, assetId]) and
    // @@index([tenantId, scannerRunId, status]). Bounded LIMIT ≤501.
    ScannerFinding:
        'listScannerFindings ranks ids by tenantId (+status/severity/assetId), most severe first by a CASE on severity, LIMIT take+1 ≤501, then reads the rows by id — covered by @@index([tenantId, status, severity]) + @@index([tenantId, assetId]) and the primary key.',
    // BIA register — listBias reads the tenant's ranking population (four
    // columns, take ≤ BIA_RANK_POPULATION_CAP + 1), ranks it in memory, then
    // reads the page by id; covered by @@index([tenantId, criticality]) +
    // @@index([tenantId, processNodeId]) and the primary key.
    BusinessImpactAnalysis:
        'listBias reads the ranking population by tenantId (bounded take, four columns) and the page by tenantId + id in (…) — covered by @@index([tenantId, criticality]) + @@index([tenantId, processNodeId]) and the primary key; the recovery-priority sort is in memory.',
    // Vendor-doc extraction — listVendorDocExtractions filters by tenantId
    // (+vendorId/status), ordered by createdAt; covered by
    // @@index([tenantId, vendorId]) + @@index([tenantId, status]). Bounded take.
    VendorDocExtraction:
        'listVendorDocExtractions filters by tenantId (+vendorId/status) — covered by @@index([tenantId, vendorId]) + @@index([tenantId, status]); bounded take.',
    // Vendor answer proposals — listProposals filters by (tenantId, extractionId)
    // (+status); covered by @@index([tenantId, extractionId]) + @@index([tenantId, status]).
    VendorAnswerProposal:
        'listProposals filters by (tenantId, extractionId) (+status) — covered by @@index([tenantId, extractionId]) + @@index([tenantId, status]); bounded by one extraction.',
    // Vendor monitor — the sweep + getVendorMetrics filter by (tenantId, enabled)
    // / (tenantId, vendorId); covered by @@unique([tenantId, vendorId]) +
    // @@index([tenantId, enabled]). Bounded take.
    VendorMonitor:
        'vendor-monitoring sweep filters by (tenantId, enabled); getVendorPosture by (tenantId, vendorId) — covered by @@unique([tenantId, vendorId]) + @@index([tenantId, enabled]); bounded take.',
    // Vendor posture events — the timeline reads by (tenantId, vendorId) ordered
    // by occurredAt; getVendorMetrics filters by (tenantId, eventType, occurredAt).
    // Covered by @@index([tenantId, vendorId, occurredAt]) + @@index([tenantId, eventType]).
    VendorPostureEvent:
        'getVendorPosture filters by (tenantId, vendorId) ordered occurredAt; metrics by (tenantId, eventType, occurredAt) — covered by @@index([tenantId, vendorId, occurredAt]) + @@index([tenantId, eventType]); bounded take.',
    // Policy-template mapping — linkPolicyControls reads existing links by
    // policyId (+ controlId in-filter) to dedupe before createMany; covered
    // by @@index([tenantId, policyId]) (policyId is the leading filter under
    // the RLS-bound tenantId) and @@unique([policyId, controlId]). Bounded
    // by the supplied controlIds (max 200), never a full per-tenant list.
    PolicyControlLink:
        'linkPolicyControls reads existing links by policyId (+ controlId in-filter) to dedupe — covered by @@index([tenantId, policyId]) + @@unique([policyId, controlId]); bounded by controlIds input.',
    // Policy review workflow — evidence-to-retain checklist listed by
    // tenantId + policyId, ordered by sortOrder; covered by
    // @@index([tenantId, policyId]). Bounded take:200.
    PolicyEvidenceItem:
        'listPolicyEvidenceItems filters by tenantId + policyId, orders by sortOrder — covered by @@index([tenantId, policyId]); bounded take:200.',
    // Business-KPI — dau-mau-aggregator builds a tenantId→plan map with a
    // full BillingAccount scan (cross-tenant, no filter). One row per
    // paying tenant (tenantId @unique) → table bounded by tenant count;
    // a 5-min full scan of a small table is cheap, not a per-tenant list.
    BillingAccount:
        'Business-KPI dau-mau-aggregator scans all BillingAccount rows to build the tenantId→plan map; tenantId @unique means one row per paying tenant (bounded by tenant count) — cheap full scan, no per-tenant list query.',
    // Business-KPI — onboarding-abandonment-sweep findMany filters by
    // updatedAt window + completedAt/startedAt (cross-tenant, no tenantId
    // filter). TenantOnboarding has tenantId @unique → exactly one row per
    // tenant, so the table is bounded by tenant count; a daily full scan
    // over a narrow window is cheap and is not a per-tenant list query.
    TenantOnboarding:
        'Business-KPI onboarding-abandonment-sweep scans by updatedAt window across all tenants; tenantId @unique means one row per tenant (table bounded by tenant count) — full scan is cheap, no per-tenant list query.',
    // EI-3 — SCIM Groups listed/looked-up by tenantId (+ unique externalId);
    // covered by @@index([tenantId]) + @@unique([tenantId, externalId]); bounded take:200.
    ScimGroup:
        'EI-3 scimListGroups filters by tenantId (take:200); reconcile looks up by [tenantId, memberIds has] — @@index([tenantId]) + @@unique([tenantId, externalId]) suffice.',
    // RQ-2 — breach history lists by tenantId ordered by detectedAt;
    // covered by @@index([tenantId, detectedAt]).
    RiskAppetiteBreach:
        'RQ-2 listBreaches filters by tenantId, orders by detectedAt DESC — covered by @@index([tenantId, detectedAt]); bounded take:200.',
    // RQ-2 — one config row per tenant, fetched by tenantId (unique).
    RiskAppetiteConfig:
        'RQ-2 single per-tenant config fetched by tenantId — covered by the @@unique([tenantId]) / @@index([tenantId]); never a multi-row list.',
    // RQ-4 — scenarios listed by tenantId (+ optional status) ordered by createdAt.
    RiskScenario:
        'RQ-4 listScenarios filters by tenantId (+ optional status), orders by createdAt DESC — covered by @@index([tenantId, createdAt]) + @@index([tenantId, status]); bounded take:200.',
    // RQ-5 — hierarchy nodes fetched by tenantId+type for tree/treemap.
    RiskHierarchyNode:
        'RQ-5 getTree/loadTree filters by tenantId + type — covered by @@index([tenantId, type]); bounded take:5000.',
    // RQ-5 — links fetched by tenantId+nodeId (roll-up) and tenantId+riskId (risk form).
    RiskHierarchyLink:
        'RQ-5 loadTree filters by tenantId + nodeId, getRiskNodes by tenantId + riskId — covered by @@index([tenantId, nodeId]) + @@index([tenantId, riskId]); bounded take.',
    // Vector store Phase 2.1 — the index job reads one source's chunks.
    KnowledgeChunk:
        'Two list reads. KnowledgeChunkRepository.listForSource (the index job): equality on '
        + '(tenantId, sourceModel, sourceId) ordered by chunkIndex, bounded take = '
        + 'MAX_CHUNKS_PER_SOURCE + 1 (2001); the tenant-leading @@unique([tenantId, sourceModel, '
        + 'sourceId, chunkIndex]) is exactly that shape, read in order, and is also what makes a '
        + 'position one row. listForTenant (the rebuild, scripts/knowledge-reindex.ts): tenantId '
        + 'with an id cursor, ordered by id, take = REINDEX_PAGE_SIZE (200); the @@unique([id, '
        + 'tenantId]) is that order with the tenant and sourceModule (whose rows the rebuild is '
        + 'of) as its residual. A duplicate @@index over '
        + 'either would be a second B-tree on a table the job rewrites to satisfy a matcher.',
    // The notes vault — at most 1,000 notes a workspace.
    KnowledgeNote:
        'findByPathDigests reads by (tenantId, vaultId, pathDigest IN …), exactly the '
        + '@@unique([tenantId, vaultId, pathDigest]), take = the digests asked about; '
        + 'pageUnindexed reads by tenantId ordered by id, take ≤ 100. A workspace holds one '
        + 'vault of at most 1,000 notes (NOTES_VAULT_MAX_NOTES), so the sort and the '
        + 'indexedDigest filter run over very few rows.',
    // RQ-6 — KRIs listed by tenantId (+ optional riskId/isActive) ordered by createdAt.
    KeyRiskIndicator:
        'RQ-6 listKris filters by tenantId (+ optional riskId/isActive) — covered by @@index([tenantId]) + @@index([tenantId, riskId]) + @@index([tenantId, isActive]); bounded take:500.',
    // RQ-6 — readings fetched by kriId+recordedAt (history/sparkline).
    KriReading:
        'RQ-6 getReadings/listKris filter by tenantId + kriId, order by recordedAt — covered by @@index([kriId, recordedAt]) + @@index([tenantId, kriId]); bounded take.',
    // RQ3-6 — loss events listed by tenantId (+ optional riskId) ordered by occurredAt;
    // aggregate scans by tenantId. Covered by @@index([tenantId, occurredAt]) +
    // @@index([tenantId, riskId, occurredAt]); cursor-paginated take:500.
    LossEvent:
        'RQ3-6 listLossEvents filters by tenantId (+ optional riskId), orders by occurredAt DESC; getLossEventAggregate scans by tenantId ordered by occurredAt — covered by @@index([tenantId, occurredAt]) + @@index([tenantId, riskId, occurredAt]); bounded take:500.',
    // RQ-8 — all correlation pairs for a tenant (matrix build / suggestions).
    RiskCorrelation:
        'RQ-8 getCorrelationMatrix/suggestCorrelations fetch all pairs by tenantId — covered by @@index([tenantId]); bounded take.',
    // RQ-9 — per-risk history + velocity fetched by tenantId+riskId+snapshotAt.
    RiskSnapshot:
        'RQ-9 getRiskHistory/computeVelocity filter by tenantId + riskId, order by snapshotAt — covered by @@index([tenantId, riskId, snapshotAt]); bounded take.',
    // RQ2-1 — provenance trail fetched by tenantId+riskId ordered by createdAt.
    RiskScoreEvent:
        'RQ2-1 listScoreEvents filters by tenantId + riskId, orders by createdAt — covered by @@index([tenantId, riskId, createdAt]); take clamped to 200.',
    // RQ-9 — portfolio trend fetched by tenantId ordered by snapshotAt.
    PortfolioSnapshot:
        'RQ-9 getPortfolioTrend filters by tenantId, orders by snapshotAt — covered by @@index([tenantId, snapshotAt]); bounded take.',
    // RQ-10 — report templates listed by tenantId.
    ReportTemplate:
        'RQ-10 listTemplates filters by tenantId — covered by @@index([tenantId]); bounded take:200.',
    // RQ-10 — report runs listed by tenantId ordered by createdAt.
    ReportRun:
        'RQ-10 listReports filters by tenantId, orders by createdAt DESC — covered by @@index([tenantId, createdAt]); bounded take.',
    // RQ-10 — schedules listed by tenantId + due-scan by (nextRunAt, isActive).
    ReportSchedule:
        'RQ-10 listSchedules filters by tenantId; the delivery cron scans (nextRunAt, isActive) — covered by @@index([tenantId]) + @@index([nextRunAt, isActive]); bounded take.',
    // SP-3 — delta sync lists mappings by [tenantId, provider, connectionId];
    // covered by @@index([tenantId, provider]) + @@index([connectionId]).
    IntegrationSyncMapping:
        'SP-3 delta sync filters by tenantId + provider + connectionId — covered by @@index([tenantId, provider]) + @@index([connectionId]); no curated composite index needed today.',
    // VR-3 — the canvas-rule sync findMany's a single map's nodes/edges,
    // bounded by processMapId. The `@@index([tenantId, processMapId])`
    // covers the (tenantId, processMapId) prefix; the nodeType/edgeKind
    // refinement is an in-memory-small filter over one map's bounded graph.
    ProcessNode:
        'filtered by tenantId + processMapId (one map\'s bounded node set) — covered by @@index([tenantId, processMapId]); nodeType is a small refinement.',
    ProcessEdge:
        'filtered by tenantId + processMapId (one map\'s bounded edge set) — covered by @@index([tenantId, processMapId]); edgeKind is a small refinement.',
    AccessReview:
        'filtered only by tenantId plus leading-indexed FK / status columns — Layers A/B cover its query shapes; no curated composite index needed today.',
    AccessReviewDecision:
        'filtered only by tenantId plus leading-indexed FK / status columns — Layers A/B cover its query shapes; no curated composite index needed today.',
    Asset:
        'filtered only by tenantId plus leading-indexed FK / status columns — Layers A/B cover its query shapes; no curated composite index needed today.',
    AssetRiskLink:
        'join table — fetched by tenantId plus a leading-indexed FK; Layers A/B cover its query shapes; no curated composite index needed.',
    Audit:
        'filtered only by tenantId plus leading-indexed FK / status columns — Layers A/B cover its query shapes; no curated composite index needed today.',
    AuditCycle:
        'filtered only by tenantId plus leading-indexed FK / status columns — Layers A/B cover its query shapes; no curated composite index needed today.',
    AuditLog:
        'append-only audit trail — read tenant-scoped and time-ordered via [tenantId, createdAt]; Layers A/B cover it; no curated composite index needed.',
    AuditPack:
        'filtered only by tenantId plus leading-indexed FK / status columns — Layers A/B cover its query shapes; no curated composite index needed today.',
    AutomationExecution:
        'filtered only by tenantId plus leading-indexed FK / status columns — Layers A/B cover its query shapes; no curated composite index needed today.',
    AutomationRule:
        'filtered only by tenantId plus leading-indexed FK / status columns — Layers A/B cover its query shapes; no curated composite index needed today.',
    ClauseProgress:
        'join table — fetched by tenantId plus a leading-indexed FK; Layers A/B cover its query shapes; no curated composite index needed.',
    ComplianceSnapshot:
        'time-series snapshot rows — read tenant-scoped and time-ordered; Layers A/B cover it; no curated composite index needed today.',
    ControlAsset:
        'join table — fetched by tenantId plus a leading-indexed FK; Layers A/B cover its query shapes; no curated composite index needed.',
    ControlContributor:
        'join table — fetched by tenantId plus a leading-indexed FK; Layers A/B cover its query shapes; no curated composite index needed.',
    ControlEvidenceLink:
        'join table — fetched by tenantId plus a leading-indexed FK; Layers A/B cover its query shapes; no curated composite index needed.',
    ControlException:
        'filtered only by tenantId plus leading-indexed FK / status columns — Layers A/B cover its query shapes; no curated composite index needed today.',
    ControlRequirementLink:
        'join table — fetched by tenantId plus a leading-indexed FK; Layers A/B cover its query shapes; no curated composite index needed.',
    ControlTestEvidenceLink:
        'join table — fetched by tenantId plus a leading-indexed FK; Layers A/B cover its query shapes; no curated composite index needed.',
    ControlTestPlan:
        'filtered only by tenantId plus leading-indexed FK / status columns — Layers A/B cover its query shapes; no curated composite index needed today.',
    ControlTestRun:
        'filtered only by tenantId plus leading-indexed FK / status columns — Layers A/B cover its query shapes; no curated composite index needed today.',
    FileRecord:
        'filtered only by tenantId plus leading-indexed FK / status columns — Layers A/B cover its query shapes; no curated composite index needed today.',
    Finding:
        'filtered only by tenantId plus leading-indexed FK / status columns — Layers A/B cover its query shapes; no curated composite index needed today.',
    FrameworkRequirementOrder:
        'ordering side-table — fetched by tenantId plus a leading-indexed FK; Layers A/B cover it; no curated composite index needed.',
    TenantFrameworkPack:
        'read only by pack-scope.ts as findMany({ tenantId, frameworkId }), take = the framework\'s pack count — served by @@index([tenantId, frameworkId]); no sort, so no curated composite needed.',
    IntegrationConnection:
        'filtered only by tenantId plus leading-indexed FK / status columns — Layers A/B cover its query shapes; no curated composite index needed today.',
    IntegrationExecution:
        'filtered only by tenantId plus leading-indexed FK / status columns — Layers A/B cover its query shapes; no curated composite index needed today.',
    IntegrationWebhookEvent:
        'append-only webhook log — read tenant-scoped; Layers A/B cover it; no curated composite index needed today.',
    Notification:
        'filtered only by tenantId plus leading-indexed FK / status columns — Layers A/B cover its query shapes; no curated composite index needed today.',
    NotificationOutbox:
        'outbox queue — drained tenant-scoped by status; Layers A/B cover it; no curated composite index needed today.',
    Policy:
        'filtered only by tenantId plus leading-indexed FK / status columns — Layers A/B cover its query shapes; no curated composite index needed today.',
    PolicyApproval:
        'listPending filters by tenantId + status only (the [tenantId, policyId] / [tenantId, policyVersionId] composites are FK reverse-lookup indexes) — Layers A/B cover its query shapes; no curated composite index needed today.',
    PolicyVersion:
        'fetched per policy via a leading-indexed FK; Layers A/B cover its query shapes; no curated composite index needed today.',
    ProcessEdgeControl:
        'Epic P2-PR-C reverse-lookup: filtered by (tenantId, controlId) which is the model\'s leading `@@index([tenantId, controlId])`. Result set bounded by the number of edges referencing one control (typically <10) — Layer A already covers it.',
    ProcessNodeAsset:
        'asset-node links: the reverse lookup filters by (tenantId, assetId), the model\'s leading `@@index([tenantId, assetId])`; bounded by the nodes linking one asset. Layer A covers it.',
    ProcessNodeControl:
        'control-node links: the reverse lookup filters by (tenantId, controlId), the model\'s leading `@@index([tenantId, controlId])`, and the coverage read by tenantId alone; bounded by the control nodes linking one control. Layer A covers it.',
    ProcessNodeRisk:
        'risk-node links: the reverse lookup filters by (tenantId, riskId), the model\'s leading `@@index([tenantId, riskId])`, and the facts read by (tenantId, processMapId); bounded by one map\'s graph. Layer A covers it.',
    ProcessMap:
        'filtered only by tenantId plus leading-indexed FK / status columns — Layers A/B cover its query shapes; no curated composite index needed today.',
    ProcessMapSnapshot:
        'Epic P5-PR-A version-history list: filtered by (tenantId, processMapId) which is covered by the model\'s leading `@@index([tenantId, processMapId, version])`. Capped at 200 rows in the repo (`take: 200`); no curated composite index needed.',
    ReadinessSnapshot:
        'time-series readiness chart query (Audit S5, 2026-05-24); the model carries [tenantId, frameworkKey, computedAt] composite index for the trend lookup, covered structurally by its own index — no separate LIST_QUERY_INDEXES entry needed.',
    RiskControl:
        'join table — fetched by tenantId plus a leading-indexed FK; Layers A/B cover its query shapes; no curated composite index needed.',
    RiskTreatmentPlan:
        'fetched per risk via a leading-indexed FK; Layers A/B cover its query shapes; no curated composite index needed today.',
    TaskComment:
        'fetched per task via a leading-indexed FK; Layers A/B cover its query shapes; no curated composite index needed today.',
    AuditEvidenceRequest:
        'listed by (tenantId, auditId) ordered by number through @@unique([tenantId, auditId, number]), ' +
        'and by (tenantId, status) with the overdue due-date range through @@index([tenantId, status, dueDate]); ' +
        'the email read is by id. No curated list composite needed (#6038).',
    AuditEvidenceRequestClientItem:
        'read by one request, oldest first, through @@index([tenantId, requestId, createdAt]); the removal ' +
        'checks read by file record through @@index([tenantId, fileRecordId]). At most 50 rows a request (Infleqt Audit 3b).',
    AuditEvidenceRequestNote:
        'read by one request, oldest first, through @@index([tenantId, requestId, createdAt]); the list counts per ' +
        'request through the same index. At most 200 notes a request (Infleqt Audit 4Ue).',
    AuditEvidenceRequestTemplate:
        'read by one request, oldest first, through @@index([tenantId, requestId, createdAt]); the removal and ' +
        'copy-forward read by file record through @@index([tenantId, fileRecordId]). At most 10 a request (Infleqt Audit 4Uf).',
    AuditEvidenceRequestTag:
        'read by one request through @@unique([tenantId, requestId, tagKey]); the workspace list, the label lookup and ' +
        'the list filter read by key through @@index([tenantId, tagKey]). At most 10 a request (Infleqt Audit 4Uh).',
    AuditEvidenceRequestRelation:
        'read by one request through @@unique([tenantId, firstRequestId, secondRequestId]) for the first side and ' +
        '@@index([tenantId, secondRequestId]) for the second; at most 20 a request (Infleqt Audit 4Uo).',
    AuditDatasetRefusal:
        'AuditDatasetRepository.refusalsAfter pages one dataset\'s refused lines: equality on tenantId and datasetId, ordinal ' +
        'after the cursor, ORDER BY ordinal, which is the primary key [tenantId, datasetId, ordinal]; at most 10,000 a dataset.',
    AuditDatasetMapping:
        'AuditDatasetRepository.listMappings reads a workspace\'s saved mappings, of which saveMapping keeps 50: equality on ' +
        'tenantId, served by the unique [tenantId, datasetKind, headerKey]; the sort is of at most 51 rows.',
    AuditInventoryLedgerBalance:
        'listed by one audit, newest first: equality on tenantId and auditId, ORDER BY ordinal, which is the unique ' +
        '[tenantId, auditId, ordinal]; at most 200 an audit (Infleqt Audit 7a).',
    AuditInventoryCount:
        'listed by one audit, newest first: equality on tenantId and auditId, ORDER BY number, which is the unique ' +
        '[tenantId, auditId, number]; at most 50 an audit (Infleqt Audit 7b).',
    AuditInventoryCountPlace:
        'read whole for one count: equality on tenantId and countId, ORDER BY place and ordinal, the unique ' +
        '[tenantId, countId, place, ordinal]; at most 1,000 a count (Infleqt Audit 7b).',
    AuditInventoryCountLine:
        'read whole for one count by the unique [tenantId, countId, id]; at most 1,000 a count (Infleqt Audit 7b).',
    AuditInventoryCountEntry:
        'read whole for one count by [tenantId, countId, lineId], or for one line by the unique ' +
        '[tenantId, lineId, ordinal]; at most 100 a line (Infleqt Audit 7b).',
    AuditInventoryDecision:
        'read whole for one count by @@index([tenantId, countId]), or for one line by the unique [tenantId, countLineId, ' +
        'source, ordinal]; at most 50 a line, and a few in practice (Infleqt Audit 7b-2).',
    AuditInventorySignOff:
        'read for one count, or for the counts of one audit, by the unique [tenantId, countId, ordinal]; at most 100 a ' +
        'count (Infleqt Audit 7b-2).',
    AuditInventoryRun:
        'listed by one audit and procedure, newest first, by the unique [tenantId, auditId, number], and by its list through ' +
        '@@index([tenantId, stockDatasetId]); at most a few hundred an audit (Infleqt Audit 7c).',
    AuditInventoryResult:
        'paged for one run and outcome in the order of rank, which is the primary key [tenantId, runId, outcome, rank], and by ' +
        'a few item codes through @@index([tenantId, runId, itemCode]); at most 10,000 an outcome (Infleqt Audit 7c).',
    AuditInventoryCutoffTest:
        'listed by one audit, newest first, by the unique [tenantId, auditId, number], and by its file through ' +
        '@@index([tenantId, datasetId]); at most a hundred an audit (Infleqt Audit 7e).',
    AuditInventoryCutoffCheck:
        'read for one test in the order recorded, and for a page of documents by @@index([tenantId, testId, docNo]) and the ' +
        'unique (NULLS NOT DISTINCT) [tenantId, testId, docNo, flow, bookedOn, ordinal]; at most 5,000 a test (Infleqt Audit 7e).',
    AuditInventoryExceptionLink:
        'read for the exceptions one act names, by @@index([tenantId, countId, countLineId]) and ' +
        '@@index([tenantId, runId, resultOutcome, resultRank]), for one finding or request by its own index, and for an audit ' +
        'by @@index([tenantId, auditId, itemCode]); at most 2,000 an audit read (Infleqt Audit 7f).',
    AuditInventoryEvidence:
        'read whole for one count by the unique [tenantId, countId, entryId, evidenceId]; at most 200 a count (Infleqt Audit 7b-2).',
    AuditDataset:
        'listed by one audit, newest first, through @@index([tenantId, auditId, createdAt]), 50 a page; an audit has a ' +
        'few tens. Its lines are read by raw SQL along the primary key (tenantId, datasetId, lineNo) (Infleqt Audit 6a).',
    AuditEvidenceRequestBell:
        'read by one request and person through @@unique([tenantId, requestId, userId]), and by the bells of a few ' +
        'requests through the same unique (tenantId, requestId leading); one row per person per request (Infleqt Audit 4Uk).',
    Comment:
        'read per item through a tenant-leading composite on each target column ([tenantId, <target>Id, createdAt]) and per thread through [tenantId, parentId]; no curated list composite needed.',
    TaskWatcher:
        'join table — fetched by tenantId plus a leading-indexed FK; Layers A/B cover its query shapes; no curated composite index needed.',
    TaskReminder:
        'Inflect Business P05.3. The sync reads one transaction\'s tasks\' rows by [tenantId, taskId IN (...)], led by the ' +
        'unique [tenantId, taskId, dueVersion, channel], take tasks x 4; a preference change reads the person\'s waiting ' +
        'rows by [tenantId, recipientUserId, status], its own index, take 500; the rebuild reads one workspace\'s waiting ' +
        'rows by [tenantId, status, fireAt], take 5,000; the dispatcher reads across workspaces by [status, fireAt], take ' +
        '200. No page lists reminders.',
    UserNotificationPreference:
        'Read for a known set of people in one workspace (the reminder sync and settings, P05.3) by tenantId and userId ' +
        'IN (...), take that many; the unique [userId, tenantId] and @@index([tenantId]) serve it, and nothing is sorted.',
    TenantApiKey:
        'filtered only by tenantId plus leading-indexed FK / status columns — Layers A/B cover its query shapes; no curated composite index needed today.',
    TenantCustomRole:
        'filtered only by tenantId plus leading-indexed FK / status columns — Layers A/B cover its query shapes; no curated composite index needed today.',
    TenantEntraGroupMapping:
        'listed by tenantId only (ordered by priority/createdAt, take 500); @@index([tenantId]) + @@unique([tenantId, aadGroupId]) — Layers A/B cover its query shapes; no curated composite index needed today.',
    TenantIdentityProvider:
        'filtered only by tenantId plus leading-indexed FK / status columns — Layers A/B cover its query shapes; no curated composite index needed today.',
    TenantInvite:
        'filtered only by tenantId plus leading-indexed FK / status columns — Layers A/B cover its query shapes; no curated composite index needed today.',
    TenantMembership:
        'filtered only by tenantId plus leading-indexed FK / status columns — Layers A/B cover its query shapes; no curated composite index needed today.',
    TreatmentMilestone:
        'fetched per treatment plan via a leading-indexed FK; Layers A/B cover its query shapes; no curated composite index needed today.',
    UserIdentityLink:
        'fetched per tenant / user via a leading-indexed FK; Layers A/B cover its query shapes; no curated composite index needed today.',
    UserPasskey:
        'usecases/passkeys.ts lists one person\'s passkeys in one workspace (equality on userId and tenantId, optionally rpId; take 10), served by @@index([userId, tenantId]); a person holds at most ten there.',
    Vendor:
        'filtered only by tenantId plus leading-indexed FK / status columns — Layers A/B cover its query shapes; no curated composite index needed today.',
    VendorAssessment:
        'filtered only by tenantId plus leading-indexed FK / status columns — Layers A/B cover its query shapes; no curated composite index needed today.',
    VendorAssessmentAnswer:
        'fetched per assessment via a leading-indexed FK; Layers A/B cover its query shapes; no curated composite index needed today.',
    VendorAssessmentTemplate:
        'filtered only by tenantId plus leading-indexed FK / status columns — Layers A/B cover its query shapes; no curated composite index needed today.',
    VendorAssessmentTemplateQuestion:
        'fetched per template via a leading-indexed FK; Layers A/B cover its query shapes; no curated composite index needed today.',
    VendorClientControl:
        'listed per vendor ordered by createdAt through @@index([tenantId, vendorId, createdAt]), capped at MAX_CLIENT_CONTROLS_PER_VENDOR + 1 (#6017); no curated list composite needed.',
    VendorDocument:
        'fetched per vendor via a leading-indexed FK; Layers A/B cover its query shapes; no curated composite index needed today.',
    VendorEvidenceBundle:
        'fetched per vendor via a leading-indexed FK; Layers A/B cover its query shapes; no curated composite index needed today.',
    VendorLink:
        'join table — fetched by tenantId plus a leading-indexed FK; Layers A/B cover its query shapes; no curated composite index needed.',
    VendorRelationship:
        'fetched per vendor via a leading-indexed FK; Layers A/B cover its query shapes; no curated composite index needed today.',
    // NIS2 incident response — listIncidents filters by tenantId (+ optional
    // phase / severity), orders by detectedAt DESC; covered by
    // @@index([tenantId, phase]) + @@index([tenantId, severity, detectedAt]);
    // always bounded (the route reads LIST_BACKFILL_CAP + 1, the page
    // SSR_PAGE_LIMIT, any other caller the repository's default of 200).
    Incident:
        'listIncidents filters by tenantId (+ optional phase / severity), orders by detectedAt DESC — covered by @@index([tenantId, phase]) + @@index([tenantId, severity, detectedAt]); always bounded (LIST_BACKFILL_CAP + 1 on the route, SSR_PAGE_LIMIT on the page, take:200 by default).',
    // Notification deadlines fetched per incident (detail page) and scanned
    // by [tenantId, status, dueAt] (the deadline-clock job); covered by
    // @@index([tenantId, incidentId]) + @@index([tenantId, status, dueAt]).
    IncidentNotification:
        'listed per incident (detail) and scanned by status+dueAt (deadline-clock job) — covered by @@index([tenantId, incidentId]) + @@index([tenantId, status, dueAt]); bounded take.',
    // Timeline fetched per incident ordered by `at`; covered by
    // @@index([tenantId, incidentId, at]); bounded take:500.
    IncidentTimelineEntry:
        'listIncidentTimeline filters by tenantId + incidentId, orders by at DESC — covered by @@index([tenantId, incidentId, at]); bounded take:500.',
};

// ─────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────

/**
 * All `.ts` files under `src/app-layer`, plus the agentic DRIVERS.
 *
 * The drivers directory is here because tenant-scoped `findMany` calls moved
 * into it: the static run driver was extracted verbatim out of
 * `usecases/workflow-runs.ts`, and it took the `WorkflowStep` list query with
 * it. Scanning only `src/app-layer` after that move would have quietly dropped
 * `WorkflowStep` out of the Layer C population — the guard would have reported
 * the entry as STALE and invited its deletion, which is the opposite of what
 * happened: the query is still there, it just lives one directory over.
 *
 * A guard whose population silently shrinks when code moves is the failure this
 * repo keeps finding. The scan follows the queries.
 */
function listAppLayerFiles(): string[] {
    const out: string[] = [];
    const walk = (dir: string): void => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(full);
            } else if (entry.name.endsWith('.ts')) {
                out.push(full);
            }
        }
    };
    walk(APP_LAYER_DIR);
    walk(AGENTIC_DRIVERS_DIR);
    return out;
}

/** True if a `blockIndexes` entry on `model` exactly equals `fields`. */
function hasExactBlockIndex(
    model: SchemaModel,
    fields: readonly string[],
): boolean {
    return model.blockIndexes.some(
        (idx) =>
            idx.length === fields.length &&
            idx.every((f, i) => f === fields[i]),
    );
}

/**
 * Is a foreign-key field adequately indexed for this codebase's query
 * patterns?
 *
 *   - `true` if the FK LEADS some index/uniqueness construct (a bare
 *     `WHERE fk = ?` reverse lookup is then an index scan), OR
 *   - on a tenant-scoped model, `true` if a `[tenantId, fk, ...]`
 *     composite exists: every repository query carries `tenantId`, so
 *     the universal `WHERE tenantId = ? AND fk = ?` lookup is served by
 *     that composite's leftmost prefix.
 *
 * The second clause is essential: the schema's deliberate convention
 * is to index FK columns via tenant-scoped composites, not bare
 * single-column indexes. Without this clause Layer B would flag a
 * correctly-indexed FK as a violation — a guardrail that cries wolf.
 */
function fkAdequatelyIndexed(model: SchemaModel, fk: string): boolean {
    if (leadingIndexedFields(model).has(fk)) return true;
    if (model.scalarFieldNames.includes('tenantId')) {
        const inTenantComposite = (groups: string[][]): boolean =>
            groups.some((g) => g[0] === 'tenantId' && g[1] === fk);
        if (
            inTenantComposite(model.blockIndexes) ||
            inTenantComposite(model.blockUniques)
        ) {
            return true;
        }
    }
    return false;
}

/** Map a Prisma accessor (camelCase) to its PascalCase model name. */
function accessorToModelName(accessor: string): string {
    return accessor.charAt(0).toUpperCase() + accessor.slice(1);
}

/**
 * Scan `src/app-layer` for `.findMany(` calls and return the set of
 * tenant-scoped model names that are list-queried somewhere.
 *
 * `db.task.findMany(...)` → accessor `task` → model `Task`. Accessors
 * that do not resolve to a parsed model (dynamic delegates like
 * `delegate.findMany` / `model.findMany` / `dbAny.findMany`) are
 * dropped — they are generic helpers, not a concrete model.
 */
function scanListQueryModels(): Set<string> {
    const found = new Set<string>();
    const re = /([A-Za-z_][A-Za-z0-9_]*)\.findMany\s*\(/g;
    for (const file of listAppLayerFiles()) {
        const text = fs.readFileSync(file, 'utf8');
        let m: RegExpExecArray | null;
        while ((m = re.exec(text)) !== null) {
            const modelName = accessorToModelName(m[1]);
            const model = MODEL_BY_NAME.get(modelName);
            if (!model) continue;
            if (!model.scalarFieldNames.includes('tenantId')) continue;
            found.add(modelName);
        }
    }
    return found;
}

// ─────────────────────────────────────────────────────────────────────
// Tests
// ─────────────────────────────────────────────────────────────────────

describe('schema-index-coverage — parser sanity', () => {
    // Pins the structured parser (`prisma-schema-models.ts`) against
    // known schema facts. If the parser silently breaks, every layer
    // below would pass vacuously — this catches that first.
    it('parses a meaningful number of models', () => {
        expect(MODELS.length).toBeGreaterThan(80);
    });

    it('finds the Task and TaskLink models', () => {
        expect(MODEL_BY_NAME.has('Task')).toBe(true);
        expect(MODEL_BY_NAME.has('TaskLink')).toBe(true);
    });

    it('TaskLink carries @@index([tenantId, entityType, entityId])', () => {
        const taskLink = MODEL_BY_NAME.get('TaskLink');
        expect(taskLink).toBeDefined();
        expect(taskLink?.blockIndexes).toContainEqual([
            'tenantId',
            'entityType',
            'entityId',
        ]);
    });

    it('parses field-level @id and relation FK groups', () => {
        const risk = MODEL_BY_NAME.get('Risk');
        expect(risk?.fieldIdName).toBe('id');
        // Risk has a `tenant Tenant @relation(fields: [tenantId], ...)`.
        expect(risk?.relationFkFieldGroups).toContainEqual(['tenantId']);
    });
});

describe('schema-index-coverage — Layer A: tenant-scoped models are tenant-indexed', () => {
    const tenantModels = MODELS.filter((m) =>
        m.scalarFieldNames.includes('tenantId'),
    );

    it('finds a meaningful number of tenant-scoped models (parser sanity)', () => {
        // If the parser broke, this collapses to ~0 and every other
        // assertion below would vacuously pass.
        expect(tenantModels.length).toBeGreaterThan(40);
    });

    for (const model of tenantModels) {
        const exemptReason = TENANT_INDEX_EXEMPT[model.name];
        const title = exemptReason
            ? `${model.name} — tenantId-index exempt (${exemptReason.slice(0, 60)}…)`
            : `${model.name} — tenantId leads an index/unique/id`;

        it(title, () => {
            if (exemptReason) {
                // Exempt: just record that the entry is intentional.
                expect(exemptReason.length).toBeGreaterThan(20);
                return;
            }
            // `leadingIndexedFields` recognises a tenantId-leading
            // `@@index`/`@@unique`/`@@id` AND a field-level `@id` /
            // `@unique` declared on `tenantId` itself.
            const ok = leadingIndexedFields(model).has('tenantId');
            if (!ok) {
                throw new Error(
                    `Model ${model.name} has a tenantId field but no ` +
                        `@@index / @@unique / @@id with tenantId as the FIRST ` +
                        `element. Every per-tenant query on this model is a ` +
                        `sequential scan.\n\n` +
                        `Fix: add  @@index([tenantId])  (or a composite that ` +
                        `LEADS with tenantId) to model ${model.name}.\n` +
                        `If this is a genuine exception, add it to ` +
                        `TENANT_INDEX_EXEMPT with a written reason.`,
                );
            }
            expect(ok).toBe(true);
        });
    }
});

describe('schema-index-coverage — Layer B: foreign-key fields are leading-indexed', () => {
    interface FkViolation {
        key: string;
        model: string;
        field: string;
        group: string[];
    }

    const violations: FkViolation[] = [];
    for (const model of MODELS) {
        for (const group of model.relationFkFieldGroups) {
            const first = group[0];
            if (first === 'tenantId') continue; // Layer A owns tenantId.
            if (fkAdequatelyIndexed(model, first)) continue;
            violations.push({
                key: `${model.name}.${first}`,
                model: model.name,
                field: first,
                group,
            });
        }
    }

    it('finds foreign-key relations to check (parser sanity)', () => {
        // FK groups should number well into the hundreds across the
        // schema. A near-zero count means the relation parser broke.
        const totalFkGroups = MODELS.reduce(
            (n, m) => n + m.relationFkFieldGroups.length,
            0,
        );
        expect(totalFkGroups).toBeGreaterThan(100);
    });

    it('every foreign-key field leads an index OR is in FK_INDEX_EXEMPT', () => {
        const novel = violations.filter((v) => !(v.key in FK_INDEX_EXEMPT));
        if (novel.length > 0) {
            const lines = [
                `Found ${novel.length} foreign-key field(s) that do not LEAD ` +
                    `any index/uniqueness construct and are not in ` +
                    `FK_INDEX_EXEMPT:`,
                '',
                ...novel.map(
                    (v) =>
                        `  ${v.key}  (relation fields: [${v.group.join(', ')}])`,
                ),
                '',
                'Each such FK makes the reverse lookup ("rows pointing at ',
                'parent X") a sequential scan.',
                '',
                'Fix one of:',
                `  1. Add  @@index([${'<fkField>'}])  — or a composite that`,
                '     LEADS with the FK field — to the model.',
                '  2. If the reverse lookup is genuinely never a hot path,',
                '     add an FK_INDEX_EXEMPT entry keyed "Model.field" with',
                '     a concise, honest reason (see the reason constants).',
            ];
            throw new Error(lines.join('\n'));
        }
        expect(novel.length).toBe(0);
    });

    it('FK_INDEX_EXEMPT has no stale entries (every exemption still applies)', () => {
        // If an FK gets a real index, its violation disappears — its
        // exempt entry then quietly weakens nothing, but it IS dead
        // weight that hides the win. Flag it so the entry is removed.
        const liveKeys = new Set(violations.map((v) => v.key));
        const stale = Object.keys(FK_INDEX_EXEMPT).filter(
            (k) => !liveKeys.has(k),
        );
        if (stale.length > 0) {
            throw new Error(
                `FK_INDEX_EXEMPT has ${stale.length} stale entr(y/ies) — the ` +
                    `FK now leads an index (or the field/relation was ` +
                    `renamed). Remove:\n` +
                    stale.map((k) => `  ${k}`).join('\n'),
            );
        }
        expect(stale.length).toBe(0);
    });
});

describe('schema-index-coverage — Layer C: curated composite-index registry', () => {
    for (const idx of LIST_QUERY_INDEXES) {
        it(`${idx.model} has @@index([${idx.fields.join(', ')}]) — ${idx.justification}`, () => {
            const model = MODEL_BY_NAME.get(idx.model);
            expect(model).toBeDefined();
            if (!model) return;
            const ok = hasExactBlockIndex(model, idx.fields);
            if (!ok) {
                throw new Error(
                    `Model ${idx.model} is missing the curated composite ` +
                        `index @@index([${idx.fields.join(', ')}]).\n` +
                        `Justification: ${idx.justification}\n\n` +
                        `This index backs a real list filter/sort path. ` +
                        `Removing it regresses list latency. If the ` +
                        `corresponding filter was removed, drop this ` +
                        `LIST_QUERY_INDEXES entry in the same diff.`,
                );
            }
            expect(ok).toBe(true);
        });
    }
});

describe('schema-index-coverage — Layer C-completeness: every list-queried model is triaged', () => {
    const listQueryModels = scanListQueryModels();

    it('finds tenant-scoped models that are findMany-queried (scan sanity)', () => {
        // A near-zero count means the findMany scan broke.
        expect(listQueryModels.size).toBeGreaterThan(20);
    });

    it('every list-queried tenant model is in LIST_QUERY_INDEXES or LIST_MODELS_TENANT_INDEX_SUFFICIENT', () => {
        const curated = new Set(LIST_QUERY_INDEXES.map((i) => i.model));
        const untriaged = [...listQueryModels].filter(
            (m) =>
                !curated.has(m) &&
                !(m in LIST_MODELS_TENANT_INDEX_SUFFICIENT),
        );
        if (untriaged.length > 0) {
            throw new Error(
                `Found ${untriaged.length} tenant-scoped model(s) that are ` +
                    `findMany-queried in src/app-layer but are in NEITHER ` +
                    `LIST_QUERY_INDEXES nor ` +
                    `LIST_MODELS_TENANT_INDEX_SUFFICIENT:\n\n` +
                    untriaged.map((m) => `  ${m}`).join('\n') +
                    `\n\nTriage each:\n` +
                    `  - If its list query filters/sorts on a non-leading ` +
                    `column, add an @@index AND a LIST_QUERY_INDEXES entry.\n` +
                    `  - If it filters only by tenantId + a leading-indexed ` +
                    `FK/status column, add a ` +
                    `LIST_MODELS_TENANT_INDEX_SUFFICIENT entry with a reason.`,
            );
        }
        expect(untriaged.length).toBe(0);
    });

    it('LIST_MODELS_TENANT_INDEX_SUFFICIENT has no stale entries', () => {
        // An entry whose model is no longer findMany'd anywhere is
        // dead weight — remove it.
        const stale = Object.keys(LIST_MODELS_TENANT_INDEX_SUFFICIENT).filter(
            (m) => !listQueryModels.has(m),
        );
        if (stale.length > 0) {
            throw new Error(
                `LIST_MODELS_TENANT_INDEX_SUFFICIENT has ${stale.length} ` +
                    `stale entr(y/ies) — the model is no longer ` +
                    `findMany-queried in src/app-layer (removed or renamed). ` +
                    `Remove:\n` +
                    stale.map((m) => `  ${m}`).join('\n'),
            );
        }
        expect(stale.length).toBe(0);
    });
});

describe('schema-index-coverage — registry integrity', () => {
    it('every model named in any map resolves to a real parsed model', () => {
        const referenced = new Set<string>([
            ...Object.keys(TENANT_INDEX_EXEMPT),
            ...Object.keys(FK_INDEX_EXEMPT).map((k) => k.split('.')[0]),
            ...LIST_QUERY_INDEXES.map((i) => i.model),
            ...Object.keys(LIST_MODELS_TENANT_INDEX_SUFFICIENT),
        ]);
        const unknown = [...referenced].filter((m) => !MODEL_BY_NAME.has(m));
        if (unknown.length > 0) {
            throw new Error(
                `These model names appear in a registry/exempt map but do ` +
                    `NOT resolve to a real model in the Prisma schema ` +
                    `(typo or stale after a rename):\n` +
                    unknown.map((m) => `  ${m}`).join('\n'),
            );
        }
        expect(unknown.length).toBe(0);
    });

    it('every FK_INDEX_EXEMPT entry names a real field on its model', () => {
        const bad: string[] = [];
        for (const key of Object.keys(FK_INDEX_EXEMPT)) {
            const [modelName, fieldName] = key.split('.');
            const model = MODEL_BY_NAME.get(modelName);
            if (!model) continue; // caught by the previous test.
            if (!model.hasField(fieldName)) bad.push(key);
        }
        if (bad.length > 0) {
            throw new Error(
                `These FK_INDEX_EXEMPT keys name a field that does not ` +
                    `exist on the model (renamed or removed):\n` +
                    bad.map((k) => `  ${k}`).join('\n'),
            );
        }
        expect(bad.length).toBe(0);
    });

    it('every exempt-map reason is a non-trivial string', () => {
        const allReasons = [
            ...Object.values(TENANT_INDEX_EXEMPT),
            ...Object.values(FK_INDEX_EXEMPT),
            ...Object.values(LIST_MODELS_TENANT_INDEX_SUFFICIENT),
            ...LIST_QUERY_INDEXES.map((i) => i.justification),
        ];
        for (const reason of allReasons) {
            expect(typeof reason).toBe('string');
            expect(reason.trim().length).toBeGreaterThan(10);
        }
    });
});
