/**
 * Guardrail: Epic C.5 / D.2 — rich-text sanitiser coverage (structural).
 *
 * ─── Why this is structural, not a numeric floor ────────────────────
 *
 * The previous incarnation kept a hand-curated list of usecases plus
 * `SANITISER_COVERAGE_FLOOR = 8` — a MINIMUM. That was a weak signal:
 * the floor went green while the real coverage drifted to 15 sanitised
 * usecases, and — worse — a *new* rich-text write path could land with
 * no sanitiser and the floor-of-8 would never notice (the eight known
 * entries were all still present). "At least N" cannot prove
 * completeness.
 *
 * This version derives the rich-text inventory from an authoritative,
 * already-maintained registry: `ENCRYPTED_FIELDS` in
 * `src/lib/security/encrypted-fields.ts`. Epic B REQUIRES every
 * business-content text field to be listed there (it drives
 * encrypt-on-write / decrypt-on-read). So:
 *
 *   - every encrypted business-content model IS a rich-text surface;
 *   - this guardrail asserts every such model is CLASSIFIED — either
 *     `RICH_TEXT_COVERAGE` (a usecase sanitises it),
 *     `NON_RICH_TEXT_MODELS` (the encrypted value is not user-supplied
 *     rich text — e.g. a generated secret), or `KNOWN_UNCOVERED`
 *     (a real, named gap, ratcheting to zero);
 *   - a NEW encrypted model — which a new rich-text field forces into
 *     `ENCRYPTED_FIELDS` — that is in NONE of the three buckets fails
 *     this test. That is the completeness guarantee the floor lacked.
 *
 * Server-side sanitisation must run BEFORE the row is persisted:
 * render-time sanitisation alone leaves the row dangerous to PDF
 * export, audit-pack share links, and SDK consumers reading it
 * verbatim.
 */

import * as fs from 'fs';
import * as path from 'path';

import { codeOf } from '../helpers/source-blocks';

import { ENCRYPTED_FIELDS } from '@/lib/security/encrypted-fields';

const REPO_ROOT = path.resolve(__dirname, '../..');

type Sanitizer = 'sanitizeRichTextHtml' | 'sanitizePlainText' | 'sanitizePolicyContent';

/**
 * Encrypted-content model → the usecase file(s) that route its
 * user-supplied free text through a sanitiser before the repository
 * write, and the sanitiser they are expected to use.
 *
 * Keyed by Prisma model name (matching `ENCRYPTED_FIELDS`). When a new
 * encrypted business-content model lands, add it here (or to one of
 * the two exclusion maps below) — the completeness test fails until
 * every `ENCRYPTED_FIELDS` model is classified.
 */
const RICH_TEXT_COVERAGE: Readonly<
    Record<string, { usecases: readonly string[]; sanitizer: Sanitizer }>
> = {
    PolicyVersion: { usecases: ['src/app-layer/usecases/policy.ts'], sanitizer: 'sanitizePolicyContent' },
    // `justification` is the reviewer's own words about a named person, and it
    // is read back into the review surface — so it is sanitised at the single
    // write path rather than at each reader. `decideLegacyAccount` is the only
    // way the column is ever set; the revalidation pass only ever clears it.
    LegacyIdentityAlias: {
        usecases: ['src/app-layer/usecases/legacy-reviewer-actions.ts'],
        sanitizer: 'sanitizePlainText',
    },
    Task: { usecases: ['src/app-layer/usecases/task.ts'], sanitizer: 'sanitizePlainText' },
    // #6288 — a draft verdict's rationale, gap, remediation steps and cited
    // quotes are MODEL output, read back into the evaluation tab and, in step
    // 4, into a spreadsheet. `checkAnswer` is the only path from a model
    // answer to a stored item, and it sanitises every string it keeps. The
    // assessor's note (#6289) is a person's text, sanitised by the review.
    Nis2ExternalEvaluationItem: {
        usecases: [
            'src/app-layer/ai/nis2-external-evaluation/citations.ts',
            'src/app-layer/usecases/nis2-external-review.ts',
        ],
        sanitizer: 'sanitizePlainText',
    },
    // `usecases/issue.ts` was the second write path here
    // (`addIssueComment`). Its `/issues` routes were retired, the
    // function was deleted with the rest of that parallel work-item
    // surface, and `usecases/task.ts::addTaskComment` is now the only
    // way a TaskComment body is written.
    TaskComment: {
        usecases: ['src/app-layer/usecases/task.ts'],
        sanitizer: 'sanitizePlainText',
    },
    Comment: {
        usecases: ['src/app-layer/usecases/comments.ts'],
        sanitizer: 'sanitizePlainText',
    },
    AuditEvidenceRequest: {
        usecases: ['src/app-layer/usecases/audit-evidence-requests.ts'],
        sanitizer: 'sanitizePlainText',
    },
    // Infleqt Audit 3b — a Client's web link: validated as http(s) and
    // refused when `sanitizePlainText` would change it, so what is stored is
    // exactly what sanitising leaves.
    AuditEvidenceRequestClientItem: {
        usecases: ['src/app-layer/usecases/client-evidence-requests.ts'],
        sanitizer: 'sanitizePlainText',
    },
    // Infleqt Audit 4Ue — the firm's notes on a request, plain text.
    AuditEvidenceRequestNote: {
        usecases: ['src/app-layer/usecases/evidence-request-notes.ts'],
        sanitizer: 'sanitizePlainText',
    },
    // Infleqt Audit 7a: why a stock list and the accounts differ, plain text.
    AuditInventoryLedgerBalance: {
        usecases: ['src/app-layer/services/audit-inventory-records.ts'],
        sanitizer: 'sanitizePlainText',
    },
    // Infleqt Audit 7b: the reasons and notes of a test count, plain text, through
    // the same `cleanText`.
    AuditInventoryCount: { usecases: ['src/app-layer/services/audit-inventory-records.ts'], sanitizer: 'sanitizePlainText' },
    AuditInventoryCountPlace: { usecases: ['src/app-layer/services/audit-inventory-records.ts'], sanitizer: 'sanitizePlainText' },
    AuditInventoryCountEntry: { usecases: ['src/app-layer/services/audit-inventory-records.ts'], sanitizer: 'sanitizePlainText' },
    AuditInventoryDecision: { usecases: ['src/app-layer/services/audit-inventory-records.ts'], sanitizer: 'sanitizePlainText' },
    AuditInventorySignOff: { usecases: ['src/app-layer/services/audit-inventory-records.ts'], sanitizer: 'sanitizePlainText' },
    AuditInventoryRun: { usecases: ['src/app-layer/services/audit-inventory-records.ts'], sanitizer: 'sanitizePlainText' },
    AuditInventoryCutoffTest: { usecases: ['src/app-layer/services/audit-inventory-records.ts'], sanitizer: 'sanitizePlainText' },
    AuditInventoryCutoffCheck: { usecases: ['src/app-layer/services/audit-inventory-records.ts'], sanitizer: 'sanitizePlainText' },
    // `protectionReason` is wholly operator-authored: a note saying why an
    // account must never be offboarded. It is read back by the roster page and
    // will be read by anything that later renders the protected set, so it is
    // sanitised at the write path rather than at each reader.
    ConnectedIdentityAccount: {
        usecases: ['src/app-layer/usecases/identity-account-protection.ts'],
        sanitizer: 'sanitizePlainText',
    },
    // `detail` is mixed provenance: a provider rejection message is machine
    // -generated, but a REVERTED reason is written by a person, and the row is
    // read back by an operator surface and an auditor export. Sanitised in
    // `settle` rather than trusted because of the second case.
    IdentityWriteJournal: {
        usecases: ['src/app-layer/usecases/identity-write-journal.ts'],
        sanitizer: 'sanitizePlainText',
    },
    // #2861 — `detail` is the FAR END's rejection message, never operator free
    // text, and that is a STRONGER reason to sanitise rather than a weaker one:
    // untrusted text written by a third party, stored, and later rendered on an
    // operator surface. Sanitised at `settleWrite`, the one seam that can write
    // the column.
    //
    // `redactDirectoryIdentifiers` is deliberately NOT applied, unlike the
    // identity journal above. That redactor exists because a directory rejection
    // has a known grammar to match (a UPN, a DN — #2843 finding 22). An arbitrary
    // third-party system has none, so a redactor here would be a pattern list
    // pretending to be a control. The column is encrypted at rest instead, which
    // does not depend on guessing the format.
    ExternalWriteJournal: {
        usecases: ['src/app-layer/usecases/external-write-journal.ts'],
        sanitizer: 'sanitizePlainText',
    },
    // `description` on a registered agent is the operator's own account of what
    // the agent does and what it may touch. Sanitised at the single
    // agent-registry write seam before the Epic B middleware encrypts it — the
    // register export and the operator surface both decrypt and render it.
    RegisteredAgent: { usecases: ['src/app-layer/usecases/agent-registry.ts'], sanitizer: 'sanitizePlainText' },
    // A tenant-authored skill (#3680): its instructions are prompt text a model
    // trusts, and its evaluation record carries cases and answers written around
    // them. Both are sanitised at the single write seam before they are
    // scanned, hashed and encrypted — the hash is over the sanitised text, so
    // what a reviewer approves is what is stored.
    TenantSkillVersion: { usecases: ['src/app-layer/usecases/tenant-skills.ts'], sanitizer: 'sanitizePlainText' },
    // An agent's memory (agent memory, Step 1): a fact drawn from a run's tool
    // results, recalled into a later run and shown to an operator. Sanitised at
    // the single write seam before it is digested and encrypted.
    AgentMemory: { usecases: ['src/app-layer/usecases/agent-memory.ts'], sanitizer: 'sanitizePlainText' },
    // The notes vault: each note's path and text, checked and sanitised by the
    // screening every batch passes before anything is stored.
    KnowledgeNote: { usecases: ['src/app-layer/services/note-screening.ts'], sanitizer: 'sanitizePlainText' },
    // An agent profile's instructions (#4143): what a tenant tells its agent,
    // and the operator's block in every prompt the profile runs under.
    // Sanitised at the single write seam before they are scanned, hashed and
    // encrypted, so the pinned hash is over the text that is stored. A drawn
    // flow's labels (`flowJson`, Phase 1 of the agent-flow canvas) pass the
    // same `sanitizePlainText` in `prepareFlow` before the flow is checked
    // again, serialised and hashed.
    AgentProfileVersion: { usecases: ['src/app-layer/usecases/agent-profiles.ts'], sanitizer: 'sanitizePlainText' },
    // The kill switch's `reason` / `liftReason` — operator free text written
    // during an incident, sanitised at the single write seam (`requireReason`)
    // before the Epic B middleware encrypts it. Read back by the operator
    // surface and by the drill's evidence record, so render-time sanitising
    // alone would leave the row dangerous to every other consumer.
    AgentKillSwitch: { usecases: ['src/app-layer/usecases/agent-kill-switch.ts'], sanitizer: 'sanitizePlainText' },
    // The per-peer A2A kill (#3679): the same operator free text, sanitised at
    // its single write seam (`requireReason`) before encryption.
    PeerAgentKillSwitch: { usecases: ['src/app-layer/usecases/a2a-peer-kill.ts'], sanitizer: 'sanitizePlainText' },
    Finding: { usecases: ['src/app-layer/usecases/finding.ts'], sanitizer: 'sanitizePlainText' },
    Risk: { usecases: ['src/app-layer/usecases/risk.ts'], sanitizer: 'sanitizePlainText' },
    // MCP agent proposals — payloadJson (proposed entity content) + rationale
    // (agent reasoning) are sanitised in createAgentProposal (sanitizeDeep /
    // sanitizePlainText) at the propose boundary before the Epic B middleware
    // encrypts them. The highest-risk surface: external-agent output entering IC.
    AgentProposal: { usecases: ['src/app-layer/usecases/agent-proposals.ts'], sanitizer: 'sanitizePlainText' },
    // AI-governance self-assessment answer rationale — sanitised at the single
    // saveAiGovAnswer write seam before the Epic B middleware encrypts `note`.
    AiGovSelfAssessmentAnswer: { usecases: ['src/app-layer/usecases/ai-gov-self-assessment.ts'], sanitizer: 'sanitizePlainText' },
    // Agent risk assessment answer rationale — the operator's own account of
    // which guardrail is missing on an autonomous agent. Sanitised at the single
    // saveAgentAssessmentAnswer write seam before the Epic B middleware
    // encrypts `note`.
    AgentRiskAssessmentAnswer: { usecases: ['src/app-layer/usecases/agent-risk-assessment.ts'], sanitizer: 'sanitizePlainText' },
    // Vuln integration — analyst note on a CVE↔asset link, sanitised at the
    // linkCveToAsset / updateVulnerabilityStatus write seams (sanitizeOptional
    // wraps sanitizePlainText for the three-state contract).
    AssetVulnerability: { usecases: ['src/app-layer/usecases/vulnerability.ts'], sanitizer: 'sanitizePlainText' },
    // Scanner ingestion — ScannerFinding.description (scanner message; can
    // quote source/secrets), sanitised in ingestScannerRun at the upsert
    // seam before the Epic B middleware encrypts it.
    ScannerFinding: { usecases: ['src/app-layer/usecases/scanner-ingestion.ts'], sanitizer: 'sanitizePlainText' },
    // BIA — analyst `notes` (SPOFs / recovery gaps), sanitised in
    // createBia/updateBia before the Epic B middleware encrypts them.
    BusinessImpactAnalysis: { usecases: ['src/app-layer/usecases/business-impact-analysis.ts'], sanitizer: 'sanitizePlainText' },
    // RQ3-6 — loss-event narrative + reviewer justification; sanitised
    // at the single createLossEvent write seam before the Epic B
    // middleware persists them.
    LossEvent: { usecases: ['src/app-layer/usecases/loss-event.ts'], sanitizer: 'sanitizePlainText' },
    Vendor: { usecases: ['src/app-layer/usecases/vendor.ts'], sanitizer: 'sanitizePlainText' },
    VendorDocument: { usecases: ['src/app-layer/usecases/vendor.ts'], sanitizer: 'sanitizePlainText' },
    // #6017 — the client-side control's paraphrase (and its reference).
    VendorClientControl: { usecases: ['src/app-layer/usecases/vendor-client-controls.ts'], sanitizer: 'sanitizePlainText' },
    VendorAssessment: { usecases: ['src/app-layer/usecases/vendor.ts'], sanitizer: 'sanitizePlainText' },
    VendorEvidenceBundle: {
        usecases: ['src/app-layer/usecases/vendor-assessment-review.ts'],
        sanitizer: 'sanitizePlainText',
    },
    Audit: { usecases: ['src/app-layer/usecases/audit.ts'], sanitizer: 'sanitizePlainText' },
    AuditChecklistItem: { usecases: ['src/app-layer/usecases/audit.ts'], sanitizer: 'sanitizePlainText' },
    ControlTestRun: { usecases: ['src/app-layer/usecases/control/test-plans.ts'], sanitizer: 'sanitizePlainText' },
    AccessReview: { usecases: ['src/app-layer/usecases/access-review.ts'], sanitizer: 'sanitizePlainText' },
    // PR-6 — background-check result summary (adverse-action detail).
    BackgroundCheck: { usecases: ['src/app-layer/usecases/training.ts'], sanitizer: 'sanitizePlainText' },
    AccessReviewDecision: { usecases: ['src/app-layer/usecases/access-review.ts'], sanitizer: 'sanitizePlainText' },
    ControlException: { usecases: ['src/app-layer/usecases/control/exceptions.ts'], sanitizer: 'sanitizePlainText' },
    AiSystem: { usecases: ['src/app-layer/usecases/ai-system.ts'], sanitizer: 'sanitizePlainText' },
    // RQ2-1/RQ2-2 — score-change justification narrative; sanitised
    // at the single recordScoreEvent write seam.
    RiskScoreEvent: { usecases: ['src/app-layer/usecases/risk-score-events.ts'], sanitizer: 'sanitizePlainText' },
    // #3665 — harness shortfall acceptance rationale; one write seam.
    AgentHarnessAcceptance: { usecases: ['src/app-layer/usecases/agent-harness-acceptance.ts'], sanitizer: 'sanitizePlainText' },
    // A review run's owner suggestion (#3728): model output, parsed through the
    // skill's contract and sanitised by its one writer before it is stored.
    DiscoveredAgentAttribution: { usecases: ['src/app-layer/usecases/agent-harness-attribution.ts'], sanitizer: 'sanitizePlainText' },
    // The auditor agent's narrative of a workpaper (#3749): model output, held
    // to the record by the narrative contract and sanitised by its one writer.
    AuditWorkpaperNarrative: { usecases: ['src/app-layer/usecases/audit-workpaper-narrative.ts'], sanitizer: 'sanitizePlainText' },
    RiskTreatmentPlan: { usecases: ['src/app-layer/usecases/risk-treatment-plan.ts'], sanitizer: 'sanitizePlainText' },
    TreatmentMilestone: { usecases: ['src/app-layer/usecases/risk-treatment-plan.ts'], sanitizer: 'sanitizePlainText' },
    // NIS2 Article 23 incident response — incident narrative, the filed
    // regulatory-report text, and the forensic timeline entries are all
    // user-supplied free text, sanitised at the incident usecase write
    // seams before the Epic B middleware persists them.
    Incident: { usecases: ['src/app-layer/usecases/incident.ts'], sanitizer: 'sanitizePlainText' },
    IncidentNotification: { usecases: ['src/app-layer/usecases/incident.ts'], sanitizer: 'sanitizePlainText' },
    IncidentTimelineEntry: { usecases: ['src/app-layer/usecases/incident.ts'], sanitizer: 'sanitizePlainText' },
    // feat/auditor-return-channel — AuditPackShareComment.body is external-
    // auditor free text (comment / evidence request / finding / question)
    // arriving over a public shared-pack token; sanitised at the single
    // addShareComment write seam before the Epic B middleware encrypts it.
    AuditPackShareComment: { usecases: ['src/app-layer/usecases/audit-readiness/sharing.ts'], sanitizer: 'sanitizePlainText' },
    // Inflect Business P03.1 — CRM. A lead's enquiry and a timeline note are
    // free text, sanitised as plain text by `crmText` in records.ts, the one
    // helper leads.ts (the enquiry) and timeline.ts (a note) store them through.
    CrmLead: { usecases: ['src/app-layer/usecases/crm/records.ts'], sanitizer: 'sanitizePlainText' },
    CrmTimelineEvent: { usecases: ['src/app-layer/usecases/crm/records.ts'], sanitizer: 'sanitizePlainText' },
    // The PM module (Islestone; module map, A1): every stored document passes the
    // module's one door, `sanitizeItemTextDocument`, which runs each text node
    // through sanitizePlainText and each link through sanitizeUrlText (F2b). A2's
    // writers call it; their files join here with them.
    WorkItem: { usecases: ['src/lib/pm/item-text-sanitize.ts'], sanitizer: 'sanitizePlainText' },
    PmComment: { usecases: ['src/lib/pm/item-text-sanitize.ts'], sanitizer: 'sanitizePlainText' },
    // A7c1 — an item template's description passes the same door through itemTextFromInput.
    WorkItemTemplate: { usecases: ['src/lib/pm/item-text-sanitize.ts'], sanitizer: 'sanitizePlainText' },
    // A31a — a file's name: `cleanFileName` before an upload's row is written; the stored file copies that row's.
    // (`allowReason` is written from A32 on.)
    FileUpload: { usecases: ['src/app-layer/usecases/pm/file-upload.ts'], sanitizer: 'sanitizePlainText' },
    StoredFile: { usecases: ['src/app-layer/usecases/pm/file-upload.ts'], sanitizer: 'sanitizePlainText' },
    ImportPersonMatch: { usecases: ['src/app-layer/usecases/pm/import-chain.ts'], sanitizer: 'sanitizePlainText' },
    ImportedChange: { usecases: ['src/app-layer/usecases/pm/import-run.ts'], sanitizer: 'sanitizePlainText' },
    // A9b — a public form's request passes the same cleanTitle, cleanText and
    // storedAnswersOf, and its requester's name cleanRequesterName (requester-name.ts).
    // A9c — an emailed request passes the same cleanTitle and cleanText, a
    // later email on it cleanText, both in intake-request.ts.
    IntakeFollowUp: { usecases: ['src/app-layer/usecases/pm/intake-request.ts'], sanitizer: 'sanitizePlainText' },
    IntakeRequest: { usecases: ['src/app-layer/usecases/pm/intake-request.ts', 'src/lib/pm/intake/requester-name.ts'], sanitizer: 'sanitizePlainText' },
    // A7c2 — a project template's texts: names through sanitizePlainText, descriptions through the same door.
    ProjectTemplate: { usecases: ['src/app-layer/usecases/pm/project-template.ts'], sanitizer: 'sanitizePlainText' },
    // A19c — a time entry's description.
    TimeEntry: { usecases: ['src/app-layer/usecases/pm/time-entry.ts'], sanitizer: 'sanitizePlainText' },
    // A20a — why a week was returned or reopened.
    Timesheet: { usecases: ['src/app-layer/usecases/pm/timesheet.ts'], sanitizer: 'sanitizePlainText' },
    // A13a — a review response's text.
    WorkItemReviewer: { usecases: ['src/app-layer/usecases/pm/work-item-review.ts'], sanitizer: 'sanitizePlainText' },
    // 6.3a — an entry of an agent session: a person's message, or the agent's own words, from its tool or from its run here (6.3c).
    DelegateEntry: { usecases: ['src/app-layer/usecases/pm/delegate-ask.ts', 'src/app-layer/usecases/pm/delegated-work.ts', 'src/app-layer/usecases/pm/delegate-runs.ts'], sanitizer: 'sanitizePlainText' },
    // A33a — a checklist version's description and a check's guidance.
    ChecklistVersion: { usecases: ['src/app-layer/usecases/pm/checklist.ts'], sanitizer: 'sanitizePlainText' },
    ChecklistCheck: { usecases: ['src/app-layer/usecases/pm/checklist.ts'], sanitizer: 'sanitizePlainText' },
    // A34b — an equipment library entry's remark, on create, change and import.
    ElectricalEquipment: { usecases: ['src/app-layer/usecases/pm/electrical-equipment.ts'], sanitizer: 'sanitizePlainText' },
    // A33b — a result's remark and a cancellation's reason.
    CheckResult: { usecases: ['src/app-layer/usecases/pm/checklist-record.ts'], sanitizer: 'sanitizePlainText' },
    ChecklistRecord: { usecases: ['src/app-layer/usecases/pm/checklist-record.ts'], sanitizer: 'sanitizePlainText' },
    // 7.4b — what a person wrote in a status report's sections.
    StatusReport: { usecases: ['src/app-layer/usecases/pm/status-report.ts'], sanitizer: 'sanitizePlainText' },
    // Islestone module A16 — a goal's and an initiative's description, on create and on change.
    Goal: { usecases: ['src/app-layer/usecases/pm/goal.ts'], sanitizer: 'sanitizePlainText' },
    Initiative: { usecases: ['src/app-layer/usecases/pm/initiative.ts'], sanitizer: 'sanitizePlainText' },
    // Islestone module 8.4h — a firm's name.
    Firm: { usecases: ['src/app-layer/usecases/pm/firms.ts'], sanitizer: 'sanitizePlainText' },
    // P04 — a stage change's note (why a closed deal was reopened, or a move
    // corrected) goes through the same `crmText` helper in records.ts.
    CrmStageChange: { usecases: ['src/app-layer/usecases/crm/records.ts'], sanitizer: 'sanitizePlainText' },
    // P05.1b — a private note goes through `crmText` too (private-notes.ts).
    CrmPrivateNote: { usecases: ['src/app-layer/usecases/crm/records.ts'], sanitizer: 'sanitizePlainText' },
    // What a person tells the assistant about themselves (`setMyInstructions`).
    AssistantProfile: { usecases: ['src/app-layer/usecases/assistant-profile.ts'], sanitizer: 'sanitizePlainText' },
    // Every fact goes through `screenMemoryFacts`, which keeps only its cleaned text.
    AssistantMemory: { usecases: ['src/app-layer/services/agent-memory-fact-checks.ts'], sanitizer: 'sanitizePlainText' },
    // P09.2a — a campaign revision's subjects and bodies are plain text, each
    // through sanitizePlainText in reviseCrmCampaign before the template check.
    CrmCampaignRevision: { usecases: ['src/app-layer/usecases/crm/campaign-revisions.ts'], sanitizer: 'sanitizePlainText' },
    CrmQuoteDecision: { usecases: ['src/app-layer/usecases/crm/quote-values.ts'], sanitizer: 'sanitizePlainText' },
    // P25.3f — what OTHER means on a bill that is not for an order (`cleanNote`).
    ErpBillOrderStatement: { usecases: ['src/app-layer/usecases/erp/bill-order-statements.ts'], sanitizer: 'sanitizePlainText' },
    // P17 — the filer's names and addresses are one-line text, each through
    // sanitizePlainText in cleanLine; the numbers beside them are digits only.
    ErpTaxFilerProfile: { usecases: ['src/app-layer/usecases/erp/tax-rules.ts'], sanitizer: 'sanitizePlainText' },
    // P17 — why the ledger and the return differ, in the signer's own words.
    ErpTaxBridgeSignoff: { usecases: ['src/app-layer/usecases/erp/tax-packages.ts'], sanitizer: 'sanitizePlainText' },
    // P19 — a tax adjustment's explanation, and the names, addresses and accounts a
    // SAF-T file carries, each value sanitised before it is checked and stored.
    ErpCitProfile: { usecases: ['src/app-layer/usecases/erp/details-support.ts'], sanitizer: 'sanitizePlainText' },
    ErpCitEntry: { usecases: ['src/app-layer/usecases/erp/cit/entries.ts'], sanitizer: 'sanitizePlainText' },
    ErpSaftProfile: { usecases: ['src/app-layer/usecases/erp/details-support.ts'], sanitizer: 'sanitizePlainText' },
    ErpSaftParty: { usecases: ['src/app-layer/usecases/erp/details-support.ts'], sanitizer: 'sanitizePlainText' },
    // P06.3a — a presentation's recipient and note go through `quoteText` too.
    CrmQuotePresentation: { usecases: ['src/app-layer/usecases/crm/quote-values.ts'], sanitizer: 'sanitizePlainText' },
    // P06.3b — a finance queue step's note goes through `quoteText` too.
    CrmInvoiceIntentEvent: { usecases: ['src/app-layer/usecases/crm/quote-values.ts'], sanitizer: 'sanitizePlainText' },
    CrmSalesOrderEvent: { usecases: ['src/app-layer/usecases/crm/quote-values.ts'], sanitizer: 'sanitizePlainText' },
    // P07.1 — an invoice reference's note goes through `quoteText` too.
    CrmInvoiceLink: { usecases: ['src/app-layer/usecases/crm/quote-values.ts'], sanitizer: 'sanitizePlainText' },
    // P07.3 — a reconciled issue attempt's note goes through `quoteText` too.
    CrmInvoiceAttempt: { usecases: ['src/app-layer/usecases/crm/quote-values.ts'], sanitizer: 'sanitizePlainText' },
    // P07.3b — a balance check's and an invoice fact's notes go through `quoteText` too.
    CrmInvoiceBalanceObservation: { usecases: ['src/app-layer/usecases/crm/quote-values.ts'], sanitizer: 'sanitizePlainText' },
    CrmInvoiceStatusFact: { usecases: ['src/app-layer/usecases/crm/quote-values.ts'], sanitizer: 'sanitizePlainText' },
    // The note settling an invoice ERP also issued goes through `quoteText` too.
    CrmInvoiceErpNotice: { usecases: ['src/app-layer/usecases/crm/quote-values.ts'], sanitizer: 'sanitizePlainText' },
    // P08.2 — a synced conversation's subject, and each message's subject,
    // body and addresses, are whatever the sender wrote: sanitised as plain
    // text by `cleanText` / `cleanAddress` in mail-sync.ts, the one writer.
    CrmMailThread: { usecases: ['src/app-layer/usecases/crm/mail-sync.ts'], sanitizer: 'sanitizePlainText' },
    CrmMailMessage: { usecases: ['src/app-layer/usecases/crm/mail-sync.ts'], sanitizer: 'sanitizePlainText' },
    // P08.2 — a reply's text is what the member typed, sanitised as plain
    // text in `queueCrmMailReply`; its subject and recipient are derived from
    // the conversation's sanitised subject and sender.
    CrmMailReply: { usecases: ['src/app-layer/usecases/crm/mail-replies.ts'], sanitizer: 'sanitizePlainText' },
    // P10.3a — a delivery note's address and its template field values are
    // what the fulfilment worker typed (or the accepted buyer's address),
    // each through sanitizePlainText in delivery-notes.ts before it is checked.
    CrmDeliveryNote: { usecases: ['src/app-layer/usecases/crm/delivery-notes.ts'], sanitizer: 'sanitizePlainText' },
    // P25.3e — why the rest of a sales order is not wanted.
    ErpSalesOrder: { usecases: ['src/app-layer/usecases/erp/sales-orders.ts'], sanitizer: 'sanitizePlainText' },
    // P20.1 — a statement line's texts are whatever the payer and the bank
    // wrote: each through `plain` (sanitizePlainText) in the one writer,
    // `recordStatementInTx`.
    ErpBankStatementLine: { usecases: ['src/app-layer/usecases/erp/bank-statements.ts'], sanitizer: 'sanitizePlainText' },
    // A movement's reference is copied from its first line's, already plain.
    ErpBankMovement: { usecases: ['src/app-layer/usecases/erp/bank-statements.ts'], sanitizer: 'sanitizePlainText' },
    // P20.2 — a person's note on a bank match, sanitised in `proposeErpBankMatch`.
    ErpBankMatch: { usecases: ['src/app-layer/usecases/erp/bank-matches.ts'], sanitizer: 'sanitizePlainText' },
    // P22 — what HR typed: the name and numbers of a statutory record, the
    // salary, the refusal a protocol gave, and an absence's certificate and
    // note, each through sanitizePlainText before it is checked. A submission's
    // register payload is built from those stored values.
    ErpEmployeeStatutoryRecord: { usecases: ['src/app-layer/usecases/erp/hr/statutory.ts'], sanitizer: 'sanitizePlainText' },
    ErpEmploymentContractVersion: { usecases: ['src/app-layer/usecases/erp/hr/contracts.ts'], sanitizer: 'sanitizePlainText' },
    ErpEmploymentSubmission: { usecases: ['src/app-layer/usecases/erp/hr/submissions.ts'], sanitizer: 'sanitizePlainText' },
    ErpAbsence: { usecases: ['src/app-layer/usecases/erp/hr/absences.ts'], sanitizer: 'sanitizePlainText' },
    // P32.3 — an overtime order's number and why a limit was passed, each through `labourText`.
    ErpLabourRecord: { usecases: ['src/app-layer/usecases/erp/hr/labour-records.ts'], sanitizer: 'sanitizePlainText' },
    // P23 — what a payroll specialist typed: a pay component's label, and the
    // notes on a run.
    ErpPayComponent: { usecases: ['src/app-layer/usecases/erp/hr/payroll/components.ts'], sanitizer: 'sanitizePlainText' },
    ErpPayRun: { usecases: ['src/app-layer/usecases/erp/hr/payroll/runs.ts'], sanitizer: 'sanitizePlainText' },
    // P24 — what a payroll specialist typed: a name as the register spells it,
    // what a reviewer found about a month in doubt, and a benefit's address and
    // a sick note's particulars, both through `requireText` in benefits/gate.ts.
    ErpInsuredPersonDetail: { usecases: ['src/app-layer/usecases/erp/hr/declarations/details.ts', 'src/app-layer/usecases/erp/hr/benefits/gate.ts'], sanitizer: 'sanitizePlainText' },
    ErpDeclarationEmployerDetail: { usecases: ['src/app-layer/usecases/erp/hr/declarations/details.ts'], sanitizer: 'sanitizePlainText' },
    ErpDeclarationDispute: { usecases: ['src/app-layer/usecases/erp/hr/declarations/disputes.ts'], sanitizer: 'sanitizePlainText' },
    ErpBenefitChange: { usecases: ['src/app-layer/usecases/erp/hr/benefits/gate.ts'], sanitizer: 'sanitizePlainText' },
    ErpSickDocument: { usecases: ['src/app-layer/usecases/erp/hr/benefits/gate.ts'], sanitizer: 'sanitizePlainText' },
    // P27.1 — a record of a former system, every text of it sanitised in `stageErpMigrationRows`.
    ErpMigrationRow: { usecases: ['src/app-layer/usecases/erp/cutover/migration-packs.ts'], sanitizer: 'sanitizePlainText' },
    // P21 — who is paid, what for and what a drawer's keeper wrote: each value a
    // person typed goes through sanitizePlainText in its one writer, before it is
    // checked. An account number is reduced to capitals and digits after that.
    ErpPayee: { usecases: ['src/app-layer/usecases/erp/payment-payees.ts'], sanitizer: 'sanitizePlainText' },
    ErpPaymentObligation: { usecases: ['src/app-layer/usecases/erp/payment-obligations.ts'], sanitizer: 'sanitizePlainText' },
    ErpPaymentInstruction: { usecases: ['src/app-layer/usecases/erp/payment-batches.ts'], sanitizer: 'sanitizePlainText' },
    // A voucher's memo and references and a count's note go through `cashText`
    // in cash-boxes.ts, the one helper cash-vouchers.ts and cash-counts.ts use.
    ErpCashVoucher: { usecases: ['src/app-layer/usecases/erp/cash-boxes.ts'], sanitizer: 'sanitizePlainText' },
    ErpCashCount: { usecases: ['src/app-layer/usecases/erp/cash-boxes.ts'], sanitizer: 'sanitizePlainText' },
    // `EvidenceReview.comment` is the reviewer's rationale — including the
    // MANDATORY rejection reason. It is decrypted by the evidence UI, the owner
    // notification, the audit trail, PDF export and the audit-pack share link,
    // so it is sanitised at the single `reviewEvidence` write seam via the
    // three-state-preserving `sanitizeOptional` wrapper. The bulk-approve path
    // writes the source constant 'Bulk approved' — no user input reaches it.
    // `Evidence.description` (#5018) — what the evidence shows, written by the
    // JSON create, the multipart upload and the edit, all in this file.
    Evidence: { usecases: ['src/app-layer/usecases/evidence.ts'], sanitizer: 'sanitizePlainText' },
    EvidenceReview: {
        usecases: ['src/app-layer/usecases/evidence.ts'],
        sanitizer: 'sanitizePlainText',
    },
    // `Nis2SelfAssessmentAnswer.note` (answer rationale) has TWO write seams and
    // both sanitise: the wizard autosave (`onboarding-nis2.ts::saveNis2Answer`)
    // and the delegated multi-respondent submit
    // (`gap-assessment-assignment.ts::submitAssignmentAnswers`). Listing both is
    // load-bearing — a sanitiser dropped from either one fails this guard.
    Nis2SelfAssessmentAnswer: {
        usecases: [
            'src/app-layer/usecases/onboarding-nis2.ts',
            'src/app-layer/usecases/gap-assessment-assignment.ts',
        ],
        sanitizer: 'sanitizePlainText',
    },
};

/**
 * Encrypted models whose encrypted field is NOT user-supplied rich
 * text — sanitisation does not apply. Each carries a written reason.
 */
const NON_RICH_TEXT_MODELS: Readonly<Record<string, string>> = {
    AssistantChat:
        "chatTitle is the start of a person's own question to the assistant, shown to that person alone as React text (ChatsSection.tsx). No export reads it.",
    AssistantChatTurn:
        'The question, the answer and the events it was drawn from, exactly as that person was shown them: the sanitiser would change figures ' +
        '("likelihood<impact, 3>2" becomes "likelihood2"). Read by that person alone and drawn by the assistant\'s window, which renders every answer as React text.',
    ErpReliefStatement:
        'reliefFacts is JSON of calendar days, yes-or-no answers and a month (Inflect Business P29), each checked before it is written by ' +
        'usecases/erp/hr/payroll/reliefs.ts and read back strictly. It holds no text a person typed; the source beside it is sanitised there.',
    StoredUpload:
        'uploadDetails is JSON kept only until the file arrives: what a person wrote beside a file sent in pieces. No page renders it; the evidence ' +
        'it becomes is sanitised by recordEvidenceFileInTx, as every upload is.',
    ArchiveImport:
        'importOptions is the same JSON beside a ZIP (its folder, category, control and retention date). No page renders it; each evidence made from the ' +
        'archive is sanitised by recordEvidenceFileInTx.',
    WorkImport:
        "scopeEncrypted and mappingEncrypted are JSON an import works from (Islestone module A39a): a file's name, header and first rows, which its page shows as " +
        'text, and the ids each column and value was mapped to. What the import writes is sanitised by the writers it calls.',
    ImportSource:
        "credentialEncrypted is the email and API token a workspace gave for a Jira site (Islestone module A39d), or its key for Linear (A40a), sent there as they are: no page shows one, and " +
        "changing one would break the sign-in. The source's label is plain text, sanitised in usecases/pm/import-source.ts.",
    ImportStagedEntity:
        "payloadEncrypted is one row exactly as the file held it (Islestone module A39a), read by the import, by the refused rows' page as text and by their CSV, " +
        'whose writer defuses a formula. Changing it would import something else; the item it becomes is sanitised by the work item usecases.',
    ApiIdempotentRequest:
        "responseBodyEncrypted is the answer the public API gave a request (Islestone module A37b), serialised from records whose own usecases " +
        'sanitised them, kept to be given again as it was. No page renders it, and changing it would change the answer.',
    Webhook:
        "urlEncrypted is a parsed https URL and the two signing secrets are HMAC keys made here (Islestone module A37c): never rendered as HTML, " +
        'and sanitising one would corrupt it. The name is plain text, sanitised in usecases/pm/webhook.ts.',
    WebhookDelivery:
        'payloadJson is the JSON body a webhook delivery sends (Islestone module A37c), built from ids, enum values and a work item\'s already ' +
        'sanitised title; it is signed, so a changed byte would break the signature. A page shows it as text.',
    ChatChannel:
        "channelNameEncrypted is a Slack channel's name (Islestone module A38e), plain text, sanitised in usecases/pm/chat-channel.ts.",
    ChatConnection:
        "tokenEncrypted is Slack's bot token (Islestone module A38b), read by the teardown alone and carried by no response; workspaceNameEncrypted " +
        "is the Slack workspace's name, plain text, sanitised in usecases/pm/chat-connection.ts.",
    CalendarConnection:
        "tokenEncrypted is the member's OAuth token as JSON (Islestone module A18a), written by the connect and refresh paths " +
        'and read by the sync jobs alone; no response and no page carries it.',
    TimeOff:
        'offType is one of three closed codes (Islestone module A21a), held to them by TimeOffTypeSchema and padded by ' +
        'padTimeOffType in lib/pm/workload/time-off.ts, never free text.',
    PageContent:
        'A create writes a page\'s content row empty, and its one other writer is the collaboration server\'s store ' +
        '(storePageContent in usecases/pm/page-content-store.ts, held to one caller by pm-page-content-write-seam). yjsState ' +
        'is the encoded state of the collaborative editor, never HTML; contentJson and plainText are built from it by ' +
        'src/lib/pm/pages/projection.ts, which keeps only the page schema\'s nodes, marks and checked attributes, drops a ' +
        'link outside the sanitiser\'s schemes, and stores no projection of a document the schema refuses.',
    PageVersion:
        'contentJson is a copy of PageContent\'s, taken by the same store path (storePageContent, held to one caller by ' +
        'pm-page-version-write-seam) from the projection it has just validated; no usecase writes text into it, and a ' +
        'restore validates it against the page schema again (Islestone module A27a).',
    ErpVatNumberCheck:
        'viesAnswerText is VIES\'s answer word for word, whose SHA-256 the row keeps (Inflect Business P30). Nobody types it, and a ' +
        'sanitiser would change the proof. The screen reads the trader\'s name and address out of it and shows them as plain text.',
    ErpFilingPacketPart:
        'filingPartBase64 is one piece of the exact bytes of a tax filing as the server built it (Inflect Business P19), ' +
        'whose SHA-256 the packet names. Nobody supplies it, and a sanitiser would change the bytes that were approved. ' +
        'It is served only as a file download, never as markup.',
    ErpBankFeedConnection:
        'The token a bank feed\'s consent gave (Inflect Business P20.1b): an opaque provider credential no ' +
        'person types and no screen shows, never free text.',
    ErpBankAccount:
        'An IBAN or local account number (Inflect Business P20.1), reduced to capitals and digits by ' +
        'normaliseBankIdentifier in usecases/erp/bank-accounts.ts before it is stored, never free text.',
    ErpTaxPackageFile:
        'taxFileBase64 is the exact bytes of a VAT or VIES file as the server built it (Inflect Business P17), ' +
        'base64 of windows-1251 text whose SHA-256 the package names. Nobody supplies it, and a sanitiser ' +
        'would change the bytes that were approved. It is served only as a file download, never as markup.',
    ErpPayrollHistoryMonth:
        'historyFigures is one month of pay brought over from a former system (Inflect Business P27) as JSON: whole cents ' +
        'under a closed list of names, parsed strictly. It holds no text, and a sanitiser would break the hash beside it.',
    ErpPayslip:
        'frozenInput, payslipFigures and payslipDelta are the payroll engine\'s own input and output as JSON (Inflect ' +
        'Business P23): minutes, amounts, dates and codes. The one typed text in them is a pay component\'s label, ' +
        'already sanitised when the component was recorded, and changing it here would break the keyed hash beside it.',
    ErpSalaryInstruction:
        'instructionPayee and instructionIban are copied from the ErpEmployeeStatutoryRecord, sanitised when it was ' +
        'saved, and instructionAmount is the engine\'s own figure (Inflect Business P23).',
    ErpDeclarationRecord:
        'recordPayload is one declaration 1 record as the engine worked it out (Inflect Business P24): codes, dates, ' +
        'days and amounts, with the name and identifier sanitised when they were saved. A change here would break the keyed hash an approver named.',
    ErpDeclarationColumn:
        'columnPayload is one declaration 6 column\'s amounts, worked out by the engine (Inflect Business P24). No text.',
    ErpDeclarationProtocol:
        'protocolBase64 is the exact bytes an authority returned (Inflect Business P24), kept with their SHA-256; a ' +
        'sanitiser would destroy the evidence. It is served only as a file download, never as markup.',
    ErpOfficialFile:
        'officialFileBase64 is the exact bytes ERP wrote for an authority (Inflect Business P32), from approved records ' +
        'sanitised when they were saved, kept with their SHA-256. It is served only as a file download, never as markup.',
    ErpYearSettlement:
        'yearFacts holds names, references and employers, each through sanitizePlainText in usecases/erp/hr/year-end/facts.ts ' +
        '(Inflect Business P32.3), with codes, days and whole cents; yearFigures is worked out from them and from payslips, and a ' +
        'change would break the keyed hash an approver named. differenceEvidence goes through requireReference, which sanitises it.',
    ErpYearStatement:
        'statementRows is built from approved settlements (Inflect Business P32.3), whose texts were sanitised when they were ' +
        'saved. A change here would break the keyed hash an approver named.',
    ErpNoiCertificate:
        'certificatePayload is built from the saved details, document and payroll records, each sanitised when it was ' +
        'recorded (Inflect Business P24). A change here would break the keyed hash an approver named.',
    CrmImportRow:
        'stagedCells is a CSV row exactly as received (Inflect Business P03.3), a JSON array of strings ' +
        'kept so the row can be planned again and sent back in the reject list. Sanitising it would change ' +
        'what the file said; it is rendered only as React text, and every value a commit stores passes ' +
        'through crmName / crmEmail / crmPhone in usecases/crm/records.ts first.',
    CrmPerson:
        'An e-mail address and a phone number (Inflect Business P03.1): validated to that shape by ' +
        'crmEmail / crmPhone in usecases/crm/records.ts before they are stored, never free text.',
    CrmChannelConnection:
        'A mailbox or calendar address and the grant token its provider issued (Inflect Business P08.1): ' +
        'the address is normalised to an e-mail shape by channelAddressField in ' +
        'usecases/crm/channel-connections.ts before it is stored, and the token is an opaque provider ' +
        'credential no person types and no screen shows; neither is free text.',
    AuditPackItem:
        'snapshotJson is a machine-built JSON string (#5150) — `JSON.stringify` '
        + 'of a frozen row, never typed by a person and never rendered as markup. '
        + 'Its free-text CONTENT is sanitised at the source: the test-run notes '
        + 'and finding summary it copies are sanitised when the run is recorded, '
        + 'and sanitising the serialised JSON here would corrupt it. Encrypted so '
        + 'the copy is not plaintext at rest, which is a confidentiality concern '
        + 'rather than a rendering one.',
    HostConsumerMessage:
        'body is the EXACT JSON-RPC request bytes a host sent (#3861), kept ' +
        'so the stored body can be proved to be the one that arrived. ' +
        'Sanitising it would break that proof — bodyDigest would no longer ' +
        'match — and it is never rendered. The task text inside it reaches a ' +
        'model only through the inbound provenance envelope, which labels it ' +
        'third-party and scans it there.',
    HostConsumerKillSwitch:
        'reason and liftReason are a person\'s PLAIN-TEXT words about an ' +
        'incident (#3861), already passed through sanitizePlainText at the ' +
        'usecase, as PeerAgentKillSwitch is. Not rich text: there is no markup ' +
        'surface to sanitise.',
    TenantSecuritySettings:
        'auditStreamSecretEncrypted is a system-generated HMAC secret, ' +
        'never user-supplied free text — there is nothing to sanitise.',
    AutomationRule:
        'webhookSecretEncrypted is an HMAC signing key. It is opaque bytes ' +
        'used only as a crypto key — never rendered, never user rich text. ' +
        'Sanitising it would corrupt the signature.',
    PmAutomationRule:
        'actionConfigJson has no writer yet: A35a made the table, for the outbox ' +
        'to ask who listens, and the engine (A35b) only reads it, putting each text ' +
        'through sanitizePlainText as it writes it. The usecase that saves a rule ' +
        '(A35d) moves this entry to RICH_TEXT_COVERAGE.',
    UserCalendarConnection:
        'tokenEncrypted is the OAuth payload a provider issued (access token, ' +
        'refresh token, expiry) as machine-built JSON. Never typed by a person, ' +
        'never rendered; sanitising it would corrupt the credential (#5937).',
    Agent365WorkIqToken:
        'tokenEncrypted is the access token Entra issued for one agent run ' +
        '(Agent 365 Step 5a). Machine-issued, never typed by a person, never ' +
        'rendered; sanitising it would corrupt the credential.',
    Agent365WorkIqToolCatalogue:
        'toolsJson is the tool list a Work IQ server returned to a reviewer ' +
        '(Agent 365 Step 5b2), machine-built JSON kept 15 minutes for pinning. ' +
        'Never typed by a person; its hashes are what a pin records, so ' +
        'sanitising it would make every pin disagree with the live server.',
    WorkflowRun:
        'contextJson/summary are engine-internal accumulated state — a JSON ' +
        'snapshot of read-tool outputs (tenant data already sanitised at its own ' +
        'write path) plus engine-generated synthesis text. Not a new user-supplied ' +
        'rich-text input; any PROPOSED content is sanitised by createAgentProposal ' +
        'before it enters the AgentProposal queue.',
    TenantA2aSigningKey:
        'privateKeySeed is a 32-byte Ed25519 seed (#3679), hex, minted by ' +
        '`mintA2aSigningSeed` and never supplied by a user. Key material, not ' +
        'text: it is never rendered, returned or logged, and sanitising it would ' +
        'only risk corrupting the key.',
    ProbeRunTarget:
        'endpoint is the exact URL a signed scope named and the contract verified ' +
        '(https, canonical spelling, no query, no credentials). It is an identifier, ' +
        'not text a person wrote: stored as signed so its keyed digest stays the ' +
        'finding reference, and shown only as its origin.',
    ProbeRunOutcome:
        'excerpt is the EXACT text a probed agent returned, inside the signed report ' +
        '(step 8a). Sanitising it would change the bytes the report signed; the ' +
        'contract already refuses a secret shape in it, it never reaches a finding, ' +
        'an audit row or evidence, and its one reader renders it as React text.',
    A2aPushSubscription:
        'token is an opaque value a pinned peer chose for Inflect to echo in the '
        + 'X-A2A-Notification-Token header of each push (#6123). It is a credential, '
        + 'not text: it is never rendered, and sanitising it would change the value '
        + 'the peer compares.',
    PeerAgentMessage:
        'body is the EXACT signed bytes of an A2A task or result (#3679), kept so ' +
        'the receipt\'s digest re-verifies. Sanitising it would change bytes and ' +
        'break the very signature the row exists to prove; it is never rendered ' +
        '(the receipt list returns statements and signatures, no body), and the ' +
        'task text that reaches a run is labelled third-party and scanned there.',
    AgentRunCodeArtefact:
        'codeFileContent is the exact bytes (base64) of a file a run_code program wrote, ' +
        'and codeFileName its one-segment name, held to the read-back name rule. Opaque ' +
        'file content, not rich text: sanitising it would corrupt a chart or a CSV and ' +
        'break the sha256 stored beside it. Rendered only as a download or an image, never ' +
        'as HTML (Step 5).',
    WorkflowRunCheckpoint:
        'transcriptJson and resultsJson hold the EXACT API bytes of the conversation a ' +
        'Tool Runner run continues from when its segment is retried (#5854 item 3). ' +
        'Never rendered, never returned by any route, and cleared when the run parks, is ' +
        'held for a person or settles; sanitising them would change the bytes a thinking ' +
        'block\'s signature binds, so the API would refuse the continued conversation.',
    WorkflowRunDeferral:
        'transcriptJson holds the EXACT API bytes of the conversation a Tool ' +
        'Runner run resumes from after a deferral (Step 2f, #5530). It is never ' +
        'rendered, never returned by any route, and cleared when the run resumes ' +
        'or settles; sanitising it would change the bytes a thinking block\'s ' +
        'signature binds, so the API would refuse the resumed conversation.',
    Nis2ExternalAssessmentChunk:
        'text is a CHUNK of a client\'s evidence document uploaded into an ' +
        'external NIS2 assessment (#6286), cut by the knowledge store\'s parser ' +
        'and chunkers. Nobody types it: it is derived from a scanned file, and a ' +
        'verdict\'s citation must match it verbatim, so re-sanitising would ' +
        'break the check that a quoted passage is in the document. It is ' +
        'rendered only as React text and reaches a model only through the AI ' +
        'Guard (guardParsedDocument at read time).',
    KnowledgeVault:
        'vaultFolders is a JSON list of folder paths the administrator ticked, ' +
        'each in the one form normaliseNotePath gives it. It decides which note ' +
        'paths are accepted and is shown as plain React text, never as HTML; a ' +
        'note path itself is refused when sanitising would change it ' +
        '(note-screening.ts).',
    KnowledgeChunk:
        'text is a CHUNK of a source row\'s text (vector store Phase 1.4), cut ' +
        'by the index pipeline from a field that is sanitised at its own write ' +
        'path (a policy version\'s content, a control description). Nobody types ' +
        'it: it is derived, and re-sanitising a chunk would make its contentHash ' +
        'disagree with the source it was cut from. It reaches a reader as plain ' +
        'text and a model only through the guarded query path (Phase 3).',
    WorkflowStep:
        'inputJson/outputJson are per-step tool payloads (engine-internal), same ' +
        'reasoning as WorkflowRun — derived from already-sanitised reads + engine ' +
        'synthesis, never rendered as HTML; proposed content is sanitised downstream.',
};

/**
 * Real, named coverage gaps — encrypted business-content models whose
 * write path is not yet proven to sanitise. This is a RATCHET: it must
 * trend to zero. Each entry carries a written reason + a ratchet
 * target. A new entry here is a deliberate, reviewed admission — not a
 * place to silently park new rich-text surfaces.
 */
const KNOWN_UNCOVERED: Readonly<Record<string, string>> = {
    // EMPTY — the ratchet reached zero. The last two entries
    // (EvidenceReview, Nis2SelfAssessmentAnswer) were closed by wiring
    // sanitizePlainText into `evidence.ts::reviewEvidence` and
    // `gap-assessment-assignment.ts::submitAssignmentAnswers`. The
    // Nis2SelfAssessmentAnswer reason had also gone stale: it claimed "no write
    // usecase yet", but by then TWO existed — `onboarding-nis2.ts` (already
    // sanitising) and the delegated-submit path (not). A stale reason on a
    // ratchet entry is how a real gap hides in plain sight, which is why the
    // KNOWN_UNCOVERED cap below is now 0 rather than a standing allowance.
};

const fileExists = (rel: string) => fs.existsSync(path.join(REPO_ROOT, rel));
// codeOf() masks comments at the READ SEAM (#2246): the import/call assertions
// below are about CODE — a comment naming `sanitizePlainText(` must not stand
// in for the call. String literals are preserved (the import path is one).
const readFile = (rel: string) => codeOf(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'));

describe('rich-text sanitiser coverage — structural completeness', () => {
    it('every encrypted-content model is classified (the completeness guarantee)', () => {
        // A new rich-text field forces its model into ENCRYPTED_FIELDS
        // (Epic B requirement). If that model is in none of the three
        // buckets, it is an unclassified rich-text surface — fail.
        const classified = new Set([
            ...Object.keys(RICH_TEXT_COVERAGE),
            ...Object.keys(NON_RICH_TEXT_MODELS),
            ...Object.keys(KNOWN_UNCOVERED),
        ]);
        const unclassified = Object.keys(ENCRYPTED_FIELDS).filter(
            (m) => !classified.has(m),
        );
        if (unclassified.length > 0) {
            throw new Error(
                [
                    `Encrypted business-content model(s) not classified for`,
                    `rich-text sanitiser coverage:`,
                    ...unclassified.map((m) => `  - ${m}`),
                    ``,
                    `Each ENCRYPTED_FIELDS model is a rich-text surface. Add`,
                    `it to RICH_TEXT_COVERAGE (with the sanitising usecase),`,
                    `NON_RICH_TEXT_MODELS (if the value is not user rich`,
                    `text), or KNOWN_UNCOVERED (a real gap, with a reason).`,
                ].join('\n'),
            );
        }
    });

    it('detects an unclassified new encrypted model (regression proof)', () => {
        // Simulate a new rich-text field landing on a new model — Epic B
        // forces it into ENCRYPTED_FIELDS. With no classification entry
        // it must be flagged: this is the bypass the old numeric floor
        // could not catch.
        const classified = new Set([
            ...Object.keys(RICH_TEXT_COVERAGE),
            ...Object.keys(NON_RICH_TEXT_MODELS),
            ...Object.keys(KNOWN_UNCOVERED),
        ]);
        const withNewModel = { ...ENCRYPTED_FIELDS, NewlyAddedRichTextModel: ['body'] };
        const unclassified = Object.keys(withNewModel).filter(
            (m) => !classified.has(m),
        );
        expect(unclassified).toEqual(['NewlyAddedRichTextModel']);
    });

    it('no classification entry references a model absent from ENCRYPTED_FIELDS (no stale)', () => {
        const stale = [
            ...Object.keys(RICH_TEXT_COVERAGE),
            ...Object.keys(NON_RICH_TEXT_MODELS),
            ...Object.keys(KNOWN_UNCOVERED),
        ].filter((m) => !(m in ENCRYPTED_FIELDS));
        expect(stale).toEqual([]);
    });

    it('NON_RICH_TEXT_MODELS + KNOWN_UNCOVERED each carry a written reason', () => {
        for (const reason of [
            ...Object.values(NON_RICH_TEXT_MODELS),
            ...Object.values(KNOWN_UNCOVERED),
        ]) {
            expect(reason.trim().length).toBeGreaterThan(20);
        }
    });

    it('KNOWN_UNCOVERED is a ratchet — it is now at zero', () => {
        // Reached zero. Re-admitting an entry here means raising this cap in
        // the same diff, which is the conversation the ratchet exists to force.
        expect(Object.keys(KNOWN_UNCOVERED).length).toBeLessThanOrEqual(0);
    });

    const coverageEntries = Object.entries(RICH_TEXT_COVERAGE).flatMap(
        ([model, { usecases, sanitizer }]) =>
            usecases.map((u) => [model, u, sanitizer] as const),
    );

    it.each(coverageEntries)(
        '%s — %s imports AND calls %s',
        (model, relPath, sanitizer) => {
            if (!fileExists(relPath)) {
                throw new Error(
                    `RICH_TEXT_COVERAGE[${model}] references a missing file: ` +
                        `${relPath}. If the usecase moved, update the path.`,
                );
            }
            const src = readFile(relPath);
            const importRe = new RegExp(
                String.raw`import\s+\{[^}]*\b${sanitizer}\b[^}]*\}\s+from\s+['"]@/lib/security/sanitize['"]`,
            );
            if (!importRe.test(src)) {
                throw new Error(
                    `${relPath} (rich-text writer for ${model}) does not ` +
                        `import { ${sanitizer} } from '@/lib/security/sanitize'. ` +
                        `Server-side sanitisation must run before the repository ` +
                        `write.`,
                );
            }
            const withoutImport = src.replace(src.match(importRe)?.[0] ?? '', '');
            if (!new RegExp(String.raw`\b${sanitizer}\s*\(`).test(withoutImport)) {
                throw new Error(
                    `${relPath} imports ${sanitizer} but never calls it — ` +
                        `a dangling import is a silent bypass for ${model}.`,
                );
            }
        },
    );
});
