/**
 * The fresh-DB schema-drift gate must actually RUN IN CI, blocking.
 *
 * ─── Why this file exists ───────────────────────────────────────────
 *
 * `scripts/check-fresh-db-schema-drift.mjs` + the committed residue
 * `prisma/fresh-db-schema-drift.expected.sql` are the enforcement half
 * of #2367: a database built only from `prisma/migrations` must
 * reproduce `prisma/schema`, modulo a documented residue.
 *
 * That enforcement lives in a single `ci.yml` step. Which means it can
 * be **deleted by an unrelated CI edit, and the failure mode of
 * deleting it is a green pass, not a red one** — exactly the hazard
 * `tests/guardrails/bundle-budget-runs-after-build.test.ts` was
 * written for, in its own words.
 *
 * It was found the hard way: an adversarial review of #2367 PR1
 * deleted the `Gate: fresh-DB schema drift` step from `ci.yml` and ran
 * every ci.yml-reading guard in the repo — 12 suites, 148 tests, all
 * GREEN. The residue file silently stopped being enforced and nothing
 * anywhere noticed. A guard whose own presence is unguarded is
 * decoration one level up.
 *
 * ─── What is asserted, and why each clause earns its place ──────────
 *
 *  1. The step EXISTS, pinned by exact `workflow:job` equality rather
 *     than a `>=` count or a `.some()`. A `.some()` over zero steps is
 *     false, but a filtered set that empties for an unrelated reason
 *     (job renamed, workflow split) would make a count-based
 *     assertion pass with nothing left to check.
 *  2. It runs AFTER the migrations are applied. Before them, the
 *     database is empty, the diff is enormous, and the gate would
 *     either fail permanently or — worse — be "fixed" by widening the
 *     residue file until it passed.
 *  3. It is UNCONDITIONAL: no `if:`, and no `continue-on-error`. Both
 *     turn a gate into a notification while leaving it visible in the
 *     YAML, which is the most expensive failure of the three because
 *     it survives a reviewer reading the file.
 *  4. Its subjects exist: the script, the residue file, and the
 *     `db:check-schema-drift` npm script the step invokes. A step
 *     whose command 404s is a red CI, not a silent hole — but a
 *     RENAMED script with the step left pointing at the old name is
 *     caught here rather than at 3am.
 *  5. The residue file contains the signed-off statements and NOTHING
 *     ELSE — a floor AND a ceiling. See the two residue tests below.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import * as yaml from 'js-yaml';

import { parseSchemaModels } from '../helpers/prisma-schema-models';

const ROOT = path.resolve(__dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const SCRIPT = 'scripts/check-fresh-db-schema-drift.mjs';
const RESIDUE = 'prisma/fresh-db-schema-drift.expected.sql';
const NPM_SCRIPT = 'db:check-schema-drift';

type Step = {
    name?: string;
    run?: string;
    if?: unknown;
    'continue-on-error'?: unknown;
};
type Job = { steps?: Step[] };
type Workflow = { jobs?: Record<string, Job> };

const runsTheGate = (s: Step) => String(s.run ?? '').includes(NPM_SCRIPT);
const appliesMigrations = (s: Step) =>
    /prisma\s+migrate\s+deploy|db:(migrate|deploy)\b/.test(String(s.run ?? ''));

/** Every (workflow, job) site that runs the gate, with its ordering facts. */
const sites: Array<{
    site: string;
    gateIndex: number;
    migrateIndex: number;
    guarded: boolean;
    tolerated: boolean;
}> = [];

for (const file of fs.readdirSync(path.join(ROOT, '.github/workflows'))) {
    if (!/\.ya?ml$/.test(file)) continue;
    const wf = yaml.load(read(`.github/workflows/${file}`)) as Workflow;
    for (const [jobId, job] of Object.entries(wf?.jobs ?? {})) {
        const steps = job.steps ?? [];
        const gateIndex = steps.findIndex(runsTheGate);
        if (gateIndex === -1) continue;
        const step = steps[gateIndex];
        sites.push({
            site: `${file}:${jobId}`,
            gateIndex,
            migrateIndex: steps.findIndex(appliesMigrations),
            guarded: step.if !== undefined,
            tolerated: step['continue-on-error'] !== undefined,
        });
    }
}

/**
 * The residue file's SQL statements, comments and blank lines removed.
 *
 * Everything below is asserted on this parsed set, never with a
 * whole-file `toContain`. A `toContain('emailHash')` over this file
 * would be satisfied by the header paragraph that EXPLAINS emailHash —
 * so deleting the statement while keeping the prose would pass. That is
 * `assertion-needle-uniqueness` Class D, and it caught this file's
 * first draft at +2 over the ceiling.
 */
const residueStatements = (): string[] =>
    read(RESIDUE)
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('--'));

/**
 * The three statement shapes that have been argued for in the residue
 * file's header prose.
 *
 * ALL THREE ARE NOW PERMANENT — none can be expressed in Prisma at any
 * cost. Group 3 was OPEN while the ControlException referential action was
 * undecided; #2411 settled it by installing the Postgres 15+ column-scoped
 * `ON DELETE SET NULL (<column>)`, and the #2356 carve-out extended the same
 * decision to eight more sites. A column list is syntax Prisma's DSL does not
 * have, which is what makes the divergence permanent rather than pending —
 * the same reason as group 2, reached by a different route.
 */
/**
 * The signed-off residue, enumerated MEMBER BY MEMBER.
 *
 * This used to be `{ name, count, re }` — an exact count plus a regex. That is
 * one property short, and the gap is not theoretical: group 3's ADD arm ended
 * `FOREIGN KEY .+;`, so the REFERENTIAL ACTION ITSELF WAS UNPINNED. Changing
 * `ON DELETE RESTRICT` to `ON DELETE CASCADE` in the residue file kept the
 * count at 4 and kept the unclassified set empty, and the gate went green on a
 * statement asserting the opposite behaviour. Exact count, wrong membership,
 * passing for the wrong reason.
 *
 * Members are now verbatim strings and the assertion is SET EQUALITY. The count
 * falls out of the enumeration instead of being asserted beside it, so the two
 * can no longer disagree. That buys two distinct failures where there was one:
 *
 *   a statement the diff produces that nobody signed off  -> unclassified
 *   a signed-off statement edited in place                -> missing member
 *
 * ADDING A MEMBER HERE IS THE ONLY WAY TO WIDEN THE RESIDUE, and that is the
 * point. Signing off is an edit to TEST CODE; pasting drift is an edit to a
 * DATA FILE. The data-file edit alone always fails. To hide real drift you must
 * come here, name the group and paste the statement verbatim — which is an
 * argument a reviewer can see, not a paste they might skim.
 */
const SIGNED_OFF: Array<{ name: string; members: readonly string[] }> = [
    {
        name: 'group 1 — GAP-21 hash columns, NOT NULL in DB / optional in schema',
        members: [
            'ALTER TABLE "User" ALTER COLUMN "emailHash" DROP NOT NULL;',
            'ALTER TABLE "UserIdentityLink" ALTER COLUMN "emailAtLinkTimeHash" DROP NOT NULL;',
        ],
    },
    {
        name: 'group 2 — pg_trgm GIN indexes Prisma cannot declare',
        members: [
            'DROP INDEX "Control_code_trgm_idx";',
            'DROP INDEX "Control_name_trgm_idx";',
            'DROP INDEX "Control_objective_trgm_idx";',
        ],
    },
    {
        name: 'group 3 — column-scoped SET NULL FKs Prisma cannot express',
        members: [
            'ALTER TABLE "AccessReview" DROP CONSTRAINT "AccessReview_evidenceFileRecordId_tenantId_fkey";',
            'ALTER TABLE "AssetVulnerability" DROP CONSTRAINT "AssetVulnerability_remediationTaskId_tenantId_fkey";',
            'ALTER TABLE "ControlException" DROP CONSTRAINT "ControlException_compensatingControlId_tenantId_fkey";',
            'ALTER TABLE "ControlException" DROP CONSTRAINT "ControlException_renewedFromId_tenantId_fkey";',
            'ALTER TABLE "Evidence" DROP CONSTRAINT "Evidence_assetId_tenantId_fkey";',
            'ALTER TABLE "Evidence" DROP CONSTRAINT "Evidence_fileRecordId_tenantId_fkey";',
            'ALTER TABLE "Evidence" DROP CONSTRAINT "Evidence_taskId_tenantId_fkey";',
            'ALTER TABLE "FileRecord" DROP CONSTRAINT "FileRecord_previousFileRecordId_tenantId_fkey";',
            'ALTER TABLE "RiskSuggestionItem" DROP CONSTRAINT "RiskSuggestionItem_assetId_tenantId_fkey";',
            'ALTER TABLE "ScannerFinding" DROP CONSTRAINT "ScannerFinding_assetId_tenantId_fkey";',
            'ALTER TABLE "AssetVulnerability" ADD CONSTRAINT "AssetVulnerability_remediationTaskId_tenantId_fkey" FOREIGN KEY ("remediationTaskId", "tenantId") REFERENCES "Task"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "ScannerFinding" ADD CONSTRAINT "ScannerFinding_assetId_tenantId_fkey" FOREIGN KEY ("assetId", "tenantId") REFERENCES "Asset"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "AccessReview" ADD CONSTRAINT "AccessReview_evidenceFileRecordId_tenantId_fkey" FOREIGN KEY ("evidenceFileRecordId", "tenantId") REFERENCES "FileRecord"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "ControlException" ADD CONSTRAINT "ControlException_compensatingControlId_tenantId_fkey" FOREIGN KEY ("compensatingControlId", "tenantId") REFERENCES "Control"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "ControlException" ADD CONSTRAINT "ControlException_renewedFromId_tenantId_fkey" FOREIGN KEY ("renewedFromId", "tenantId") REFERENCES "ControlException"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "Evidence" ADD CONSTRAINT "Evidence_taskId_tenantId_fkey" FOREIGN KEY ("taskId", "tenantId") REFERENCES "Task"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "Evidence" ADD CONSTRAINT "Evidence_assetId_tenantId_fkey" FOREIGN KEY ("assetId", "tenantId") REFERENCES "Asset"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "Evidence" ADD CONSTRAINT "Evidence_fileRecordId_tenantId_fkey" FOREIGN KEY ("fileRecordId", "tenantId") REFERENCES "FileRecord"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "FileRecord" ADD CONSTRAINT "FileRecord_previousFileRecordId_tenantId_fkey" FOREIGN KEY ("previousFileRecordId", "tenantId") REFERENCES "FileRecord"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "RiskSuggestionItem" ADD CONSTRAINT "RiskSuggestionItem_assetId_tenantId_fkey" FOREIGN KEY ("assetId", "tenantId") REFERENCES "Asset"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
        ],
    },
    {
        name: 'group 4 — #2356 batch 2, ten more column-scoped SET NULL FKs',
        // Same shape and same reason as group 3, kept SEPARATE rather than
        // appended so provenance stays readable: group 3 invented the
        // column-scoped form (20260911120000, 20260911160000); these arrived
        // with 20260913000000_tenant_fks_composite_batch2.
        //
        // Why they are residue at all: the FK carries `tenantId` so a
        // cross-tenant reference is unrepresentable, and its referential action
        // is `ON DELETE SET NULL ("<the fk column>")` — a column list Prisma's
        // DSL has no syntax for. With a required `tenantId` in the FK the schema
        // renders RESTRICT, so the diff proposes replacing the column-scoped
        // constraint with a RESTRICT one, permanently, and we refuse
        // permanently. The group 3 prose in the residue file is the long form.
        //
        // FOUR SITES THAT LOOK LIKE THESE ARE DELIBERATELY ABSENT:
        // Finding.controlId, Finding.compensatingControlId,
        // IntegrationExecution.controlId and Task.controlId. `Control.tenantId`
        // is NULLABLE — a Control with a NULL tenant is a GLOBAL library
        // control — so a composite FK there would make a tenant-scoped child
        // unable to reference one. If a later batch adds them here, that is the
        // claim to challenge.
        members: [
            'ALTER TABLE "AiDecisionLog" DROP CONSTRAINT "AiDecisionLog_aiSystemId_tenantId_fkey";',
            'ALTER TABLE "ControlTestEvidenceLink" DROP CONSTRAINT "ControlTestEvidenceLink_evidenceId_tenantId_fkey";',
            'ALTER TABLE "Evidence" DROP CONSTRAINT "Evidence_riskId_tenantId_fkey";',
            'ALTER TABLE "Finding" DROP CONSTRAINT "Finding_auditId_tenantId_fkey";',
            'ALTER TABLE "KeyRiskIndicator" DROP CONSTRAINT "KeyRiskIndicator_riskId_tenantId_fkey";',
            'ALTER TABLE "LossEvent" DROP CONSTRAINT "LossEvent_riskId_tenantId_fkey";',
            'ALTER TABLE "PolicyEvidenceItem" DROP CONSTRAINT "PolicyEvidenceItem_evidenceId_tenantId_fkey";',
            'ALTER TABLE "RiskAppetiteBreach" DROP CONSTRAINT "RiskAppetiteBreach_riskId_tenantId_fkey";',
            'ALTER TABLE "Task" DROP CONSTRAINT "Task_findingId_tenantId_fkey";',
            'ALTER TABLE "VendorAssessmentAnswer" DROP CONSTRAINT "VendorAssessmentAnswer_evidenceId_tenantId_fkey";',
            'ALTER TABLE "AiDecisionLog" ADD CONSTRAINT "AiDecisionLog_aiSystemId_tenantId_fkey" FOREIGN KEY ("aiSystemId", "tenantId") REFERENCES "AiSystem"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "ControlTestEvidenceLink" ADD CONSTRAINT "ControlTestEvidenceLink_evidenceId_tenantId_fkey" FOREIGN KEY ("evidenceId", "tenantId") REFERENCES "Evidence"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "Evidence" ADD CONSTRAINT "Evidence_riskId_tenantId_fkey" FOREIGN KEY ("riskId", "tenantId") REFERENCES "Risk"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "Finding" ADD CONSTRAINT "Finding_auditId_tenantId_fkey" FOREIGN KEY ("auditId", "tenantId") REFERENCES "Audit"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "PolicyEvidenceItem" ADD CONSTRAINT "PolicyEvidenceItem_evidenceId_tenantId_fkey" FOREIGN KEY ("evidenceId", "tenantId") REFERENCES "Evidence"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "RiskAppetiteBreach" ADD CONSTRAINT "RiskAppetiteBreach_riskId_tenantId_fkey" FOREIGN KEY ("riskId", "tenantId") REFERENCES "Risk"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "KeyRiskIndicator" ADD CONSTRAINT "KeyRiskIndicator_riskId_tenantId_fkey" FOREIGN KEY ("riskId", "tenantId") REFERENCES "Risk"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "LossEvent" ADD CONSTRAINT "LossEvent_riskId_tenantId_fkey" FOREIGN KEY ("riskId", "tenantId") REFERENCES "Risk"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "Task" ADD CONSTRAINT "Task_findingId_tenantId_fkey" FOREIGN KEY ("findingId", "tenantId") REFERENCES "Finding"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "VendorAssessmentAnswer" ADD CONSTRAINT "VendorAssessmentAnswer_evidenceId_tenantId_fkey" FOREIGN KEY ("evidenceId", "tenantId") REFERENCES "Evidence"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
        ],
    },
    {
        name: 'group 5 — #2356 batch 3b, the last nineteen column-scoped SET NULL FKs',
        // The same permanent divergence as groups 3 and 4, and the end of
        // #2356's measured population apart from the four Control sites in
        // #2532.
        //
        // NINE of these declared `onDelete: SetNull`; the other TEN declared
        // nothing and took Prisma's default for an OPTIONAL relation, which IS
        // SetNull. All nineteen were already SET NULL in the database, so the
        // migration preserves behaviour rather than changing it — and Prisma's
        // own generated SQL for them proposes RESTRICT, which is why every ADD
        // in 20260913020000 is rewritten by hand rather than taken as
        // generated.
        //
        // Four are SELF-REFERENTIAL (AutomationRule.nextRuleId and elseRuleId,
        // Employee.managerId, RiskHierarchyNode.parentId). The composite is
        // trivially satisfied there — parent and child share a row's tenant —
        // but the SET NULL matters more than elsewhere: RESTRICT on a
        // self-reference makes a chain undeletable from the middle.
        members: [
            'ALTER TABLE "AccessReviewConnectedDecision" DROP CONSTRAINT "AccessReviewConnectedDecision_connectedAccountId_tenantId_fkey";',
            'ALTER TABLE "AccessReviewDecision" DROP CONSTRAINT "AccessReviewDecision_membershipId_tenantId_fkey";',
            'ALTER TABLE "AgentActionReceipt" DROP CONSTRAINT "AgentActionReceipt_auditLogId_tenantId_fkey";',
            'ALTER TABLE "Audit" DROP CONSTRAINT "Audit_auditCycleId_tenantId_fkey";',
            'ALTER TABLE "AuditPackShareComment" DROP CONSTRAINT "AuditPackShareComment_auditPackItemId_tenantId_fkey";',
            'ALTER TABLE "AutomationRule" DROP CONSTRAINT "AutomationRule_elseRuleId_tenantId_fkey";',
            'ALTER TABLE "AutomationRule" DROP CONSTRAINT "AutomationRule_nextRuleId_tenantId_fkey";',
            'ALTER TABLE "BusinessImpactAnalysis" DROP CONSTRAINT "BusinessImpactAnalysis_processMapId_tenantId_fkey";',
            'ALTER TABLE "Device" DROP CONSTRAINT "Device_employeeId_tenantId_fkey";',
            'ALTER TABLE "Employee" DROP CONSTRAINT "Employee_managerEmployeeId_tenantId_fkey";',
            'ALTER TABLE "ExternalWriteJournal" DROP CONSTRAINT "ExternalWriteJournal_connectionId_tenantId_fkey";',
            'ALTER TABLE "IdentityWriteJournal" DROP CONSTRAINT "IdentityWriteJournal_linkId_tenantId_fkey";',
            'ALTER TABLE "IntegrationExecution" DROP CONSTRAINT "IntegrationExecution_connectionId_tenantId_fkey";',
            'ALTER TABLE "IntegrationSyncMapping" DROP CONSTRAINT "IntegrationSyncMapping_connectionId_tenantId_fkey";',
            'ALTER TABLE "Policy" DROP CONSTRAINT "Policy_currentVersionId_tenantId_fkey";',
            'ALTER TABLE "ReadinessSnapshot" DROP CONSTRAINT "ReadinessSnapshot_auditCycleId_tenantId_fkey";',
            'ALTER TABLE "RiskHierarchyNode" DROP CONSTRAINT "RiskHierarchyNode_parentId_tenantId_fkey";',
            'ALTER TABLE "TenantMembership" DROP CONSTRAINT "TenantMembership_customRoleId_tenantId_fkey";',
            'ALTER TABLE "VendorAssessment" DROP CONSTRAINT "VendorAssessment_templateVersionId_tenantId_fkey";',
            'ALTER TABLE "VendorAssessmentAnswer" DROP CONSTRAINT "VendorAssessmentAnswer_templateQuestionId_tenantId_fkey";',
            'ALTER TABLE "Audit" ADD CONSTRAINT "Audit_auditCycleId_tenantId_fkey" FOREIGN KEY ("auditCycleId", "tenantId") REFERENCES "AuditCycle"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "AuditPackShareComment" ADD CONSTRAINT "AuditPackShareComment_auditPackItemId_tenantId_fkey" FOREIGN KEY ("auditPackItemId", "tenantId") REFERENCES "AuditPackItem"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "ReadinessSnapshot" ADD CONSTRAINT "ReadinessSnapshot_auditCycleId_tenantId_fkey" FOREIGN KEY ("auditCycleId", "tenantId") REFERENCES "AuditCycle"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "AccessReviewConnectedDecision" ADD CONSTRAINT "AccessReviewConnectedDecision_connectedAccountId_tenantId_fkey" FOREIGN KEY ("connectedAccountId", "tenantId") REFERENCES "ConnectedIdentityAccount"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "TenantMembership" ADD CONSTRAINT "TenantMembership_customRoleId_tenantId_fkey" FOREIGN KEY ("customRoleId", "tenantId") REFERENCES "TenantCustomRole"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "AccessReviewDecision" ADD CONSTRAINT "AccessReviewDecision_membershipId_tenantId_fkey" FOREIGN KEY ("membershipId", "tenantId") REFERENCES "TenantMembership"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "IntegrationExecution" ADD CONSTRAINT "IntegrationExecution_connectionId_tenantId_fkey" FOREIGN KEY ("connectionId", "tenantId") REFERENCES "IntegrationConnection"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "IntegrationSyncMapping" ADD CONSTRAINT "IntegrationSyncMapping_connectionId_tenantId_fkey" FOREIGN KEY ("connectionId", "tenantId") REFERENCES "IntegrationConnection"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "AutomationRule" ADD CONSTRAINT "AutomationRule_nextRuleId_tenantId_fkey" FOREIGN KEY ("nextRuleId", "tenantId") REFERENCES "AutomationRule"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "AutomationRule" ADD CONSTRAINT "AutomationRule_elseRuleId_tenantId_fkey" FOREIGN KEY ("elseRuleId", "tenantId") REFERENCES "AutomationRule"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "AgentActionReceipt" ADD CONSTRAINT "AgentActionReceipt_auditLogId_tenantId_fkey" FOREIGN KEY ("auditLogId", "tenantId") REFERENCES "AuditLog"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "BusinessImpactAnalysis" ADD CONSTRAINT "BusinessImpactAnalysis_processMapId_tenantId_fkey" FOREIGN KEY ("processMapId", "tenantId") REFERENCES "ProcessMap"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "Device" ADD CONSTRAINT "Device_employeeId_tenantId_fkey" FOREIGN KEY ("employeeId", "tenantId") REFERENCES "Employee"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "Employee" ADD CONSTRAINT "Employee_managerEmployeeId_tenantId_fkey" FOREIGN KEY ("managerEmployeeId", "tenantId") REFERENCES "Employee"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "ExternalWriteJournal" ADD CONSTRAINT "ExternalWriteJournal_connectionId_tenantId_fkey" FOREIGN KEY ("connectionId", "tenantId") REFERENCES "IntegrationConnection"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "IdentityWriteJournal" ADD CONSTRAINT "IdentityWriteJournal_linkId_tenantId_fkey" FOREIGN KEY ("linkId", "tenantId") REFERENCES "IdentityAccountLink"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "Policy" ADD CONSTRAINT "Policy_currentVersionId_tenantId_fkey" FOREIGN KEY ("currentVersionId", "tenantId") REFERENCES "PolicyVersion"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "RiskHierarchyNode" ADD CONSTRAINT "RiskHierarchyNode_parentId_tenantId_fkey" FOREIGN KEY ("parentId", "tenantId") REFERENCES "RiskHierarchyNode"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "VendorAssessment" ADD CONSTRAINT "VendorAssessment_templateVersionId_tenantId_fkey" FOREIGN KEY ("templateVersionId", "tenantId") REFERENCES "VendorAssessmentTemplate"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "VendorAssessmentAnswer" ADD CONSTRAINT "VendorAssessmentAnswer_templateQuestionId_tenantId_fkey" FOREIGN KEY ("templateQuestionId", "tenantId") REFERENCES "VendorAssessmentTemplateQuestion"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
        ],
    },
    {
        name: 'group 6 — #4465, the two vulnerability conversion pointers',
        // Same permanent divergence as groups 3-5, for two NEW columns rather
        // than reshaped constraints: `AssetVulnerability.convertedRiskId` ->
        // Risk and `.convertedFindingId` -> Finding (migration
        // 20261029213500_vulnerability_conversion_pointers). Composite so a
        // cross-tenant pointer is unrepresentable; `ON DELETE SET NULL
        // ("<column>")` because Risk and Finding are purged row by row by the
        // data-lifecycle sweep, which RESTRICT would stop and whole-row SET
        // NULL would fail on `tenantId`. Prisma renders RESTRICT; we refuse.
        members: [
            'ALTER TABLE "AssetVulnerability" DROP CONSTRAINT "AssetVulnerability_convertedFindingId_tenantId_fkey";',
            'ALTER TABLE "AssetVulnerability" DROP CONSTRAINT "AssetVulnerability_convertedRiskId_tenantId_fkey";',
            'ALTER TABLE "AssetVulnerability" ADD CONSTRAINT "AssetVulnerability_convertedRiskId_tenantId_fkey" FOREIGN KEY ("convertedRiskId", "tenantId") REFERENCES "Risk"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "AssetVulnerability" ADD CONSTRAINT "AssetVulnerability_convertedFindingId_tenantId_fkey" FOREIGN KEY ("convertedFindingId", "tenantId") REFERENCES "Finding"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
        ],
    },
    {
        name: 'group 7 — #6036, a finding\'s own cycle pointer',
        // Same permanent divergence as group 6, for one NEW column:
        // `Finding.auditCycleId` -> AuditCycle (migration
        // 20261130090000_finding_audit_review_track), the pointer a finding
        // carried forward into a new cycle has before it has an audit. It is
        // the exact shape of `Audit.auditCycleId` (group 3): composite so a
        // cross-tenant pointer is unrepresentable, `ON DELETE SET NULL
        // ("auditCycleId")` so purging a cycle nulls only the pointer. Prisma
        // renders RESTRICT; we refuse.
        members: [
            'ALTER TABLE "Finding" DROP CONSTRAINT "Finding_auditCycleId_tenantId_fkey";',
            'ALTER TABLE "Finding" ADD CONSTRAINT "Finding_auditCycleId_tenantId_fkey" FOREIGN KEY ("auditCycleId", "tenantId") REFERENCES "AuditCycle"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
        ],
    },
    {
        name: 'group 8 — #6038, an evidence request\'s control and checklist pointers',
        // Same permanent divergence as groups 6 and 7, for two NEW columns:
        // `AuditEvidenceRequest.controlId` -> Control and
        // `.auditChecklistItemId` -> AuditChecklistItem (migration
        // 20261201100000_audit_evidence_requests). Composite so a cross-tenant
        // pointer is unrepresentable; `ON DELETE SET NULL ("<column>")` so
        // deleting the control or the checklist item keeps the request and
        // nulls only the pointer. Prisma renders RESTRICT; we refuse.
        members: [
            'ALTER TABLE "AuditEvidenceRequest" DROP CONSTRAINT "AuditEvidenceRequest_auditChecklistItemId_tenantId_fkey";',
            'ALTER TABLE "AuditEvidenceRequest" DROP CONSTRAINT "AuditEvidenceRequest_controlId_tenantId_fkey";',
            'ALTER TABLE "AuditEvidenceRequest" ADD CONSTRAINT "AuditEvidenceRequest_controlId_tenantId_fkey" FOREIGN KEY ("controlId", "tenantId") REFERENCES "Control"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "AuditEvidenceRequest" ADD CONSTRAINT "AuditEvidenceRequest_auditChecklistItemId_tenantId_fkey" FOREIGN KEY ("auditChecklistItemId", "tenantId") REFERENCES "AuditChecklistItem"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
        ],
    },
    {
        name: 'group 9 — #6017, a client-side control\'s report and control pointers',
        // Same permanent divergence as group 8, for the two optional pointers
        // of a NEW table: `VendorClientControl.documentId` -> VendorDocument
        // and `.controlId` -> Control (migration
        // 20261205120000_vendor_client_controls). Composite so a cross-tenant
        // pointer is unrepresentable; `ON DELETE SET NULL ("<column>")` so
        // deleting the report or the control keeps the row and nulls only the
        // pointer. Prisma renders RESTRICT; we refuse.
        members: [
            'ALTER TABLE "VendorClientControl" DROP CONSTRAINT "VendorClientControl_controlId_tenantId_fkey";',
            'ALTER TABLE "VendorClientControl" DROP CONSTRAINT "VendorClientControl_documentId_tenantId_fkey";',
            'ALTER TABLE "VendorClientControl" ADD CONSTRAINT "VendorClientControl_documentId_tenantId_fkey" FOREIGN KEY ("documentId", "tenantId") REFERENCES "VendorDocument"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
            'ALTER TABLE "VendorClientControl" ADD CONSTRAINT "VendorClientControl_controlId_tenantId_fkey" FOREIGN KEY ("controlId", "tenantId") REFERENCES "Control"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
        ],
    },
    {
        name: 'group 10 — #6237, a client item\'s promotion pointer',
        // Same permanent divergence as group 9, for the optional pointer of a
        // NEW table: `AuditEvidenceRequestClientItem.promotedEvidenceId` ->
        // Evidence (migration 20261212100000_audit_evidence_request_client_items).
        // Composite so a cross-tenant pointer is unrepresentable;
        // `ON DELETE SET NULL ("promotedEvidenceId")` so purging the Evidence
        // row keeps the item and nulls only the pointer. Prisma renders
        // RESTRICT; we refuse.
        members: [
            'ALTER TABLE "AuditEvidenceRequestClientItem" DROP CONSTRAINT "AuditEvidenceRequestClientItem_promotedEvidenceId_tenantId_fkey";',
            'ALTER TABLE "AuditEvidenceRequestClientItem" ADD CONSTRAINT "AuditEvidenceRequestClientItem_promotedEvidenceId_tenantId_fkey" FOREIGN KEY ("promotedEvidenceId", "tenantId") REFERENCES "Evidence"("id", "tenantId") ON DELETE RESTRICT ON UPDATE CASCADE;',
        ],
    },
];

/** ERP's models: every one is named `Erp…`, but for the fixed-asset register's. */
const ERP_MODEL = /^(?:Erp|FixedAsset)/;
/** The key the database holds from an ERP table to its workspace. */
const ERP_TENANT_KEY = /^ALTER TABLE "((?:Erp|FixedAsset)\w*)" DROP CONSTRAINT "\1_tenantId_fkey";$/;

/**
 * Group 4: the ERP models leave out the relation to `Tenant` while the database
 * keeps the key (the residue file's header says why). Derived from the schema,
 * so the group cannot name a table that does declare the relation, and an ERP
 * table created without the key is missing here.
 */
const erpTenantKeys = (): string[] => {
    const statements: string[] = [];
    for (const { name: model, fields } of parseSchemaModels()) {
        if (!ERP_MODEL.test(model)) continue;
        const names = fields.map((f) => f.name);
        if (!names.includes('tenantId') || names.includes('tenant')) continue;
        statements.push(`ALTER TABLE "${model}" DROP CONSTRAINT "${model}_tenantId_fkey";`);
    }
    return statements;
};

/** Every signed-off statement, flattened. */
const signedOffMembers = (): string[] => [...SIGNED_OFF.flatMap((g) => g.members), ...erpTenantKeys()];

/**
 * The capture of `re` in `text` IF IT OCCURS EXACTLY ONCE, else NaN.
 *
 * Uniqueness before value, deliberately. A count claim that appears twice in
 * the prose is ambiguous no matter which copy is right — a reader takes the
 * first, a parser takes whichever the regex reaches — and NaN fails the
 * comparison below rather than silently reading one of them. This is the
 * `assertion-needle-uniqueness` rule applied to the DATA the guard reads
 * instead of to the guard's own needle.
 */
const soleCapture = (text: string, re: RegExp): number => {
    const scan = new RegExp(re.source, 'g');
    const captures: string[] = [];
    let hit = scan.exec(text);
    while (hit !== null) {
        captures.push(hit[1]);
        hit = scan.exec(text);
    }
    return captures.length === 1 ? Number(captures[0]) : Number.NaN;
};

/** What the residue file's HEADER PROSE claims about its own contents. */
const headerClaims = (): Record<string, number> => {
    const text = read(RESIDUE);
    return {
        total: soleCapture(text, /(\d+) statements \(THIS FILE'S CURRENT STATE\)/),
        group1: soleCapture(text, /GROUP 1 — (\d+) statements/),
        group2: soleCapture(text, /GROUP 2 — (\d+) statements/),
        group3: soleCapture(text, /GROUP 3 — (\d+) statements/),
        group3Constraints: soleCapture(text, /(\d+) × column-scoped SET NULL FKs/),
        group4: soleCapture(text, /GROUP 4 — (\d+) statements/),
    };
};

/** What the statements under the sentinel ACTUALLY contain. */
const measuredContents = (): Record<string, number> => {
    const statements = residueStatements();
    const scoped = statements.filter((s) => s.includes(' CONSTRAINT "') && !ERP_TENANT_KEY.test(s));
    const names = new Set<string>();
    for (const statement of scoped) {
        const named = /CONSTRAINT "([^"]+)"/.exec(statement);
        if (named !== null) names.add(named[1]);
    }
    return {
        total: statements.length,
        group1: statements.filter((s) => s.endsWith('DROP NOT NULL;')).length,
        group2: statements.filter((s) => s.startsWith('DROP INDEX ')).length,
        group3: scoped.length,
        group3Constraints: names.size,
        group4: statements.length - scoped.length - statements.filter((s) => !s.includes(' CONSTRAINT "')).length,
    };
};

describe('fresh-DB schema-drift gate — actually runs in CI', () => {
    it('runs at exactly the expected site (an empty selection is not a pass)', () => {
        // Exact equality, not a count. Read this off the failure
        // message if the pipeline is restructured — never compute it.
        expect(sites.map((s) => s.site).sort()).toEqual(['ci.yml:test']);
    });

    it('runs AFTER the migrations that build the database', () => {
        const wrong = sites.filter(
            (s) => s.migrateIndex === -1 || s.gateIndex < s.migrateIndex,
        );
        expect(wrong.map((s) => s.site)).toEqual([]);
    });

    it('is unconditional — no `if:` and no `continue-on-error`', () => {
        expect(sites.filter((s) => s.guarded).map((s) => s.site)).toEqual([]);
        expect(sites.filter((s) => s.tolerated).map((s) => s.site)).toEqual([]);
    });

    it('its subjects exist: script, residue file, npm script', () => {
        expect(fs.existsSync(path.join(ROOT, SCRIPT))).toBe(true);
        expect(fs.existsSync(path.join(ROOT, RESIDUE))).toBe(true);
        const pkg = JSON.parse(read('package.json')) as {
            scripts?: Record<string, string>;
        };
        expect(pkg.scripts?.[NPM_SCRIPT]).toContain(
            'check-fresh-db-schema-drift',
        );
    });

    it('every signed-off statement is still present, exactly as signed off', () => {
        // FLOOR, and now also FIDELITY. An emptied residue file would make the
        // gate demand ZERO drift and pass only on a tree that has none —
        // plausible, and exactly wrong: the 6 permanent statements (3 GAP-21
        // DROP NOT NULL + 3 pg_trgm GIN) can never be expressed in Prisma, so
        // an empty file means someone deleted the documentation of why.
        //
        // Asserted as SET MEMBERSHIP over verbatim strings rather than a count
        // per shape. A count answers "how many", which a mutated statement
        // still satisfies; membership answers "which", which it does not. This
        // is what catches ON DELETE RESTRICT being edited to ON DELETE CASCADE
        // in place — same count, different meaning, and the old assertion
        // passed it.
        const statements = new Set(residueStatements());
        const missing = signedOffMembers().filter((m) => !statements.has(m));
        expect(missing).toEqual([]);
    });

    it('the residue holds NOTHING but the signed-off statements', () => {
        // CEILING, and the direction the first version of this file left open.
        // `check-fresh-db-schema-drift.mjs` fails on any difference between the
        // diff and this file — so the cheapest way to make real new drift go
        // green is to paste the offending statement INTO the residue. The
        // script's own error message warns against exactly that; nothing
        // enforced it, and the original floor assertion
        // (`toBeGreaterThanOrEqual(6)`) structurally could not: a file only
        // ever grows past a floor.
        //
        // Together with the membership test above this is set EQUALITY, which
        // gives two distinct failures where a count gave one:
        //   a statement nobody signed off        -> unclassified, here
        //   a signed-off statement edited        -> missing member, above
        //
        // An unsigned statement is not a residue, it is undiagnosed drift
        // wearing the residue's clothes. The fix is to reconcile it — correct
        // `prisma/schema`, or write the migration — not to widen the
        // allowlist. Widening is still possible, but it must add a verbatim
        // member to SIGNED_OFF in THIS file and argue for it in the header
        // prose, which is an argument a reviewer sees rather than a paste.
        const signed = new Set(signedOffMembers());
        const unclassified = residueStatements().filter((l) => !signed.has(l));
        expect(unclassified).toEqual([]);
    });

    it('the header prose states the numbers the file actually contains', () => {
        // The residue file opens with "READ THIS BEFORE EDITING" and then
        // tells the reader how big it is and how the size splits across the
        // three permanent groups. Those numbers are the only thing sizing an
        // edit to a file whose whole security property is "widening it is an
        // argument a reviewer can see". Nothing checked them, and on
        // 2026-09-17 every one of them was wrong:
        //
        //   "26 statements (this file's current state)"   file held 84
        //   "GROUP 3 — 49 ×"                              39 constraints / 78 statements
        //
        // Neither was wrong when written. The 26 was measured at #2478 and
        // then carried unchanged through #2531 (+20) and #2535 (+38); the 49
        // was seeded as a STATEMENT count (20) and afterwards incremented by
        // CONSTRAINT counts (+10, +19), so its unit changed under it twice and
        // it ended up naming no quantity in the file at all. Both are the same
        // failure: a number in prose has no denominator beside it, so it rots
        // silently while every test around it stays green.
        //
        // NaN is the parse failure and it FAILS — a heading that stops
        // matching, or that starts matching twice, is not "unknown, carry on".
        // An emptied residue file fails here too: measured zeros cannot equal
        // the claimed 84/3/3/78/39, so the "no drift at all" tree that would
        // satisfy the gate's comparison still cannot satisfy this.
        expect(headerClaims()).toEqual(measuredContents());
    });
});
