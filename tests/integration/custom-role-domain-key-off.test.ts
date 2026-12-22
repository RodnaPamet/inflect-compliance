/**
 * A custom role that switches a domain off gets one answer from every path to
 * that domain: its lists, its records, their sub-reads and its writes.
 *
 * `ctx.permissions` (canRead, canWrite) comes from the role a custom role is
 * BASED on, so a usecase asking only that tier answers an Editor-based role
 * whatever the role's own keys say. Each case here runs twice on the same
 * workspace: as a role based on EDITOR (ADMIN for the administrator tier) with
 * the domain's keys off, which must be refused, and as the built-in roles,
 * whose answer must not be a refusal.
 *
 * The ids name nothing, so a record read or a write by somebody admitted ends
 * in "not found".
 */
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';

import { DB_URL, DB_AVAILABLE } from './db-helper';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';
import { hashForLookup } from '@/lib/security/encryption';
import { getPermissionsForRole, type PermissionSet } from '@/lib/permissions';
import type { RequestContext } from '@/app-layer/types';

import * as asset from '@/app-layer/usecases/asset';
import * as audit from '@/app-layer/usecases/audit';
import * as auditDashboard from '@/app-layer/usecases/audit-dashboard';
import * as auditReadiness from '@/app-layer/usecases/audit-readiness';
import * as clause from '@/app-layer/usecases/clause';
import * as calendar from '@/app-layer/usecases/compliance-calendar';
import * as control from '@/app-layer/usecases/control';
import * as controlExceptions from '@/app-layer/usecases/control/exceptions';
import * as controlRoi from '@/app-layer/usecases/control/roi';
import * as testPlans from '@/app-layer/usecases/control/test-plans';
import * as bia from '@/app-layer/usecases/business-impact-analysis';
import * as bowTie from '@/app-layer/usecases/bowtie-projection';
import * as finding from '@/app-layer/usecases/finding';
import * as findingReview from '@/app-layer/usecases/finding-review';
import * as frameworkCoverage from '@/app-layer/usecases/framework/coverage';
import * as frameworkDelta from '@/app-layer/usecases/framework-delta';
import * as inherited from '@/app-layer/usecases/inherited-control-data';
import * as kri from '@/app-layer/usecases/key-risk-indicator';
import * as lossEvent from '@/app-layer/usecases/loss-event';
import * as mapping from '@/app-layer/usecases/mapping';
import * as monteCarlo from '@/app-layer/usecases/monte-carlo';
import * as policy from '@/app-layer/usecases/policy';
import * as policyAttestation from '@/app-layer/usecases/policy-attestation';
import * as policyEvidence from '@/app-layer/usecases/policy-evidence';
import * as policySharePoint from '@/app-layer/usecases/policy-sharepoint-sync';
import * as report from '@/app-layer/usecases/report';
import * as risk from '@/app-layer/usecases/risk';
import * as riskAnalytics from '@/app-layer/usecases/risk-analytics';
import * as riskAppetite from '@/app-layer/usecases/risk-appetite';
import * as riskCorrelation from '@/app-layer/usecases/risk-correlation';
import * as riskDashboard from '@/app-layer/usecases/risk-dashboard';
import * as riskHierarchy from '@/app-layer/usecases/risk-hierarchy';
import * as riskPicker from '@/app-layer/usecases/risk-picker';
import * as riskReport from '@/app-layer/usecases/risk-report';
import * as riskScenario from '@/app-layer/usecases/risk-scenario';
import * as riskScoreEvents from '@/app-layer/usecases/risk-score-events';
import * as riskScoreExplanation from '@/app-layer/usecases/risk-score-explanation';
import * as riskSnapshot from '@/app-layer/usecases/risk-snapshot';
import * as riskStaleness from '@/app-layer/usecases/risk-staleness';
import * as treatmentPlan from '@/app-layer/usecases/risk-treatment-plan';
import * as riskVelocity from '@/app-layer/usecases/risk-velocity';
import * as scanner from '@/app-layer/usecases/scanner-ingestion';
import * as soa from '@/app-layer/usecases/soa';
import * as task from '@/app-layer/usecases/task';
import * as testHardening from '@/app-layer/usecases/test-hardening';
import * as vendor from '@/app-layer/usecases/vendor';
import * as vendorReview from '@/app-layer/usecases/vendor-assessment-review';
import * as vendorTemplate from '@/app-layer/usecases/vendor-assessment-template';
import * as vendorExtraction from '@/app-layer/usecases/vendor-doc-extraction';
import * as vendorMonitoring from '@/app-layer/usecases/vendor-monitoring';
import * as vulnerability from '@/app-layer/usecases/vulnerability';
import { assertCanViewReports } from '@/app-layer/policies/report.policies';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

const SUITE = `key-off-${randomUUID().slice(0, 8)}`;
const TENANT = `t-${SUITE}`;
const USER = `u-${SUITE}`;
const EMAIL = `${USER}@example.test`;
const FRAMEWORK = `FW-${SUITE}`;
/** A well-formed id that names no row. */
const NONE = 'clnone000000000000000000';

type Domain = Extract<
    keyof PermissionSet,
    'risks' | 'assets' | 'findings' | 'audits' | 'policies' | 'controls' | 'vendors' | 'frameworks' | 'tasks' | 'tests' | 'reports'
>;
type Case = readonly [name: string, run: (ctx: RequestContext) => unknown];

function contextFor(role: string, mutate?: (p: PermissionSet) => void): RequestContext {
    const appPermissions = structuredClone(getPermissionsForRole(role as never));
    mutate?.(appPermissions);
    return makeRequestContext(role, { tenantId: TENANT, tenantSlug: TENANT, userId: USER, appPermissions });
}

/** A custom role on `base` with every key of `domain` switched off. */
const withDomainOff = (domain: Domain, base = 'EDITOR') =>
    contextFor(base, (p) => {
        const keys = p[domain] as unknown as Record<string, boolean>;
        for (const key of Object.keys(keys)) keys[key] = false;
    });

/** The HTTP status a call is refused with, or `null` when it answered. */
async function statusOf(run: (ctx: RequestContext) => unknown, ctx: RequestContext): Promise<number | null> {
    try {
        await run(ctx);
        return null;
    } catch (err) {
        const status = (err as { status?: number }).status;
        return typeof status === 'number' ? status : 0;
    }
}

const READS: Record<Domain, readonly Case[]> = {
    risks: [
        ['list', (c) => risk.listRisks(c, {})],
        ['paginated list', (c) => risk.listRisksPaginated(c, { limit: 5 })],
        ['KPI counts', (c) => risk.listRiskKpiCounts(c)],
        ['detail', (c) => risk.getRisk(c, NONE)],
        ['privacy lens', (c) => risk.getRiskPrivacyLens(c, NONE)],
        ['evidence tab', (c) => risk.getRiskEvidenceTab(c, NONE)],
        ['picker', (c) => riskPicker.listRiskOptions(c)],
        ['treatment plans', (c) => treatmentPlan.listTreatmentPlans(c)],
        ['treatment plan', (c) => treatmentPlan.getTreatmentPlan(c, NONE)],
        ['overdue plans', (c) => treatmentPlan.getOverduePlans(c)],
        ['key risk indicators', (c) => kri.listKris(c)],
        ['indicator readings', (c) => kri.getReadings(c, NONE)],
        ['scenarios', (c) => riskScenario.listScenarios(c)],
        ['scenario comparison', (c) => riskScenario.getScenarioComparison(c, NONE)],
        ['latest simulation', (c) => monteCarlo.getLatestSimulation(c)],
        ['hierarchy tree', (c) => riskHierarchy.getTree(c, 'DEPARTMENT')],
        ['hierarchy treemap', (c) => riskHierarchy.getTreemapData(c, 'DEPARTMENT')],
        ['quantitative analytics', (c) => riskAnalytics.getRiskQuantitativeAnalytics(c)],
        ['coherence', (c) => riskAnalytics.getRiskCoherence(c)],
        ['dashboard', (c) => riskDashboard.getRiskDashboard(c)],
        ['appetite status', (c) => riskAppetite.getAppetiteStatus(c)],
        ['appetite breaches', (c) => riskAppetite.listBreaches(c)],
        ['correlations', (c) => riskCorrelation.getCorrelationMatrix(c)],
        ['loss events', (c) => lossEvent.listLossEvents(c)],
        ['loss event totals', (c) => lossEvent.getLossEventAggregate(c)],
        ['reports', (c) => riskReport.listReports(c)],
        ['report', (c) => riskReport.getReport(c, NONE)],
        ['report templates', (c) => riskReport.listTemplates(c)],
        ['report schedules', (c) => riskReport.listSchedules(c)],
        ['score history', (c) => riskScoreEvents.listScoreEvents(c, NONE)],
        ['score explanation', (c) => riskScoreExplanation.getScoreExplanation(c, NONE)],
        ['snapshots', (c) => riskSnapshot.getRiskHistory(c, NONE)],
        ['portfolio trend', (c) => riskSnapshot.getPortfolioTrend(c)],
        ['staleness', (c) => riskStaleness.getRiskStaleness(c)],
        ['velocity', (c) => riskVelocity.computeVelocity(c)],
        ['bow tie', (c) => bowTie.projectBowTie(c, NONE)],
        ['inherited evidence', (c) => inherited.getRiskInheritedEvidence(c, NONE)],
        ['register export', (c) => report.getReports(c)],
    ],
    assets: [
        ['list', (c) => asset.listAssets(c)],
        ['paginated list', (c) => asset.listAssetsPaginated(c, { limit: 5 })],
        ['KPI counts', (c) => asset.listAssetKpiCounts(c)],
        ['detail', (c) => asset.getAsset(c, NONE)],
        ['activity', (c) => asset.getAssetActivity(c, NONE)],
        ['evidence tab', (c) => asset.getAssetEvidenceTab(c, NONE)],
        ['vulnerabilities', (c) => vulnerability.listVulnerabilities(c)],
        ['vulnerabilities page', (c) => vulnerability.listVulnerabilitiesForPage(c)],
        ['vulnerabilities of an asset', (c) => vulnerability.listAssetVulnerabilities(c, NONE)],
        ['scanner findings of an asset', (c) => scanner.listAssetScannerFindings(c, NONE)],
        ['inherited evidence', (c) => inherited.getAssetInheritedEvidence(c, NONE)],
        ['inherited mappings', (c) => inherited.getAssetInheritedMappings(c, NONE)],
    ],
    findings: [
        ['list', (c) => finding.listFindings(c)],
        ['detail', (c) => finding.getFinding(c, NONE)],
    ],
    audits: [
        ['list', (c) => audit.listAudits(c)],
        ['detail', (c) => audit.getAudit(c, NONE)],
        ['dashboard', (c) => auditDashboard.getAuditDashboard(c)],
        ['cycles', (c) => auditReadiness.listAuditCycles(c)],
        ['cycle', (c) => auditReadiness.getAuditCycle(c, NONE)],
        ['packs', (c) => auditReadiness.listAuditPacks(c)],
        ['pack', (c) => auditReadiness.getAuditPack(c, NONE)],
    ],
    policies: [
        ['list', (c) => policy.listPolicies(c)],
        ['paginated list', (c) => policy.listPoliciesPaginated(c, { limit: 5 })],
        ['detail', (c) => policy.getPolicy(c, NONE)],
        ['activity', (c) => policy.getPolicyActivity(c, NONE)],
        ['attestation', (c) => policyAttestation.getPolicyAttestation(c, NONE)],
        ['evidence items', (c) => policyEvidence.listPolicyEvidenceItems(c, NONE)],
        ['document link status', (c) => policySharePoint.getPolicySharePointStatus(c, NONE)],
        ['inherited mappings', (c) => inherited.getPolicyInheritedMappings(c, NONE)],
    ],
    controls: [
        ['list', (c) => control.listControls(c)],
        ['detail', (c) => control.getControl(c, NONE)],
        ['dashboard', (c) => control.getControlDashboard(c)],
        ['exceptions', (c) => controlExceptions.listControlExceptions(c)],
        ['exception', (c) => controlExceptions.getControlException(c, NONE)],
        ['return on investment', (c) => controlRoi.getControlRoi(c, NONE)],
        ['best value', (c) => controlRoi.getBestValueControls(c, 5)],
        ['business impact surface', (c) => bia.getControlBiaSurface(c, NONE)],
        ['statement of applicability', (c) => soa.getSoA(c)],
    ],
    vendors: [
        ['list', (c) => vendor.listVendors(c)],
        ['detail', (c) => vendor.getVendor(c, NONE)],
        ['documents', (c) => vendor.listVendorDocuments(c, NONE)],
        ['assessments', (c) => vendorReview.listVendorAssessments(c, NONE)],
        ['reviewable assessments', (c) => vendorReview.listReviewableAssessments(c)],
        ['assessment templates', (c) => vendorTemplate.listTemplates(c)],
        ['assessment template', (c) => vendorTemplate.getTemplateTree(c, NONE)],
        ['document extractions', (c) => vendorExtraction.listVendorDocExtractions(c, NONE)],
        ['posture', (c) => vendorMonitoring.getVendorPosture(c, NONE)],
    ],
    frameworks: [
        ['clauses', (c) => clause.listClauses(c)],
        ['mappings', (c) => mapping.getFrameworkMappings(c)],
        ['updates', (c) => frameworkDelta.listTenantFrameworkUpdateViews(c)],
        ['update', (c) => frameworkDelta.getTenantFrameworkDelta(c, NONE)],
    ],
    tasks: [
        ['list', (c) => task.listTasks(c)],
        ['detail', (c) => task.getTask(c, NONE)],
        ['comments', (c) => task.listTaskComments(c, NONE)],
    ],
    tests: [
        ['plans of a control', (c) => testPlans.listControlTestPlans(c, NONE)],
        ['run', (c) => testPlans.getTestRun(c, NONE)],
    ],
    reports: [['reports area', (c) => assertCanViewReports(c)]],
};

/** Writes the built-in Editor may make, each at a record that does not exist. */
const WRITES: Record<Exclude<Domain, 'reports' | 'tests'>, readonly Case[]> = {
    risks: [
        ['edit', (c) => risk.updateRisk(c, NONE, { title: 'x' })],
        ['treatment milestone', (c) => treatmentPlan.completeMilestone(c, NONE, {})],
        ['key risk indicator', (c) => kri.updateKri(c, NONE, { name: 'x' })],
        ['scenario copy', (c) => riskScenario.cloneScenario(c, NONE, 'x')],
        ['simulation of a scenario', (c) => riskScenario.simulateScenario(c, NONE)],
        ['hierarchy link', (c) => riskHierarchy.linkRisk(c, NONE, NONE)],
    ],
    assets: [
        ['edit', (c) => asset.updateAsset(c, NONE, { name: 'x' })],
        ['vulnerability status', (c) => vulnerability.updateVulnerabilityStatus(c, NONE, { status: 'IN_PROGRESS' } as never)],
    ],
    findings: [
        ['edit', (c) => finding.updateFinding(c, NONE, { title: 'x' } as never)],
        ['text', (c) => findingReview.updateFindingText(c, NONE, { title: 'x' } as never)],
    ],
    audits: [
        ['edit', (c) => audit.updateAudit(c, NONE, { title: 'x' } as never)],
        ['checklist result', (c) => audit.updateAudit(c, NONE, { checklistUpdates: [{ id: NONE, result: 'PASS' }] } as never)],
        ['cycle edit', (c) => auditReadiness.updateAuditCycle(c, NONE, { name: 'x' } as never)],
    ],
    policies: [
        ['edit', (c) => policy.updatePolicyMetadata(c, NONE, { title: 'x' })],
        ['evidence item', (c) => policyEvidence.addPolicyEvidenceItem(c, NONE, 'x')],
    ],
    controls: [['edit', (c) => control.updateControl(c, NONE, { name: 'x' })]],
    vendors: [
        ['edit', (c) => vendor.updateVendor(c, NONE, { name: 'x' })],
        ['monitoring', (c) => vendorMonitoring.updateVendorMonitor(c, NONE, { enabled: false } as never)],
    ],
    frameworks: [
        ['clause progress', (c) => clause.updateClauseProgress(c, NONE, { notes: 'x' } as never)],
        ['update review', (c) => frameworkDelta.reviewTenantFrameworkDelta(c, NONE, 'REVIEWED')],
    ],
    tasks: [['edit', (c) => task.updateTask(c, NONE, { title: 'x' })]],
};

/** Acts of the administrator tier, asked of a role based on ADMIN. */
const ADMIN_ACTS: Partial<Record<Domain, readonly Case[]>> = {
    risks: [['delete', (c) => risk.deleteRisk(c, NONE)]],
    assets: [['delete', (c) => asset.deleteAsset(c, NONE)]],
    policies: [['document push', (c) => policySharePoint.pushPolicyToSharePoint(c, NONE)]],
    controls: [
        ['exception approval', (c) => controlExceptions.approveException(c, NONE, { expiresAt: '2099-01-01' })],
        ['exception rejection', (c) => controlExceptions.rejectException(c, NONE, { reason: 'x' })],
    ],
    vendors: [
        ['assessment review', (c) => vendorReview.reviewAssessment(c, NONE, {} as never)],
        ['assessment close', (c) => vendorReview.closeAssessment(c, NONE)],
    ],
    tests: [
        ['bulk delete', (c) => testPlans.bulkDeleteTestPlan(c, [NONE])],
        ['export', (c) => testHardening.exportTestEvidenceBundle(c, {})],
        ['copy of a run into a pack', (c) => testHardening.snapshotTestRun(c, NONE, NONE)],
    ],
};

const flat = (table: Partial<Record<Domain, readonly Case[]>>) =>
    (Object.keys(table) as Domain[]).flatMap((domain) => (table[domain] ?? []).map(([name, run]) => ({ domain, name, run })));

describeFn('a custom role with a domain switched off', () => {
    beforeAll(async () => {
        await prisma.$connect();
        await prisma.tenant.create({ data: { id: TENANT, name: TENANT, slug: TENANT } });
        await prisma.user.create({ data: { id: USER, email: EMAIL, emailHash: hashForLookup(EMAIL) } });
    });

    afterAll(async () => {
        await deleteAuditRowsForTenants(prisma, [TENANT]);
        // The built-in report templates, seeded the first time they are listed.
        await prisma.reportTemplate.deleteMany({ where: { tenantId: TENANT } });
        // Children first: a workspace's rows are RESTRICT to it.
        await prisma.readinessSnapshot.deleteMany({ where: { tenantId: TENANT } });
        await prisma.auditCycle.deleteMany({ where: { tenantId: TENANT } });
        await prisma.controlRequirementLink.deleteMany({ where: { tenantId: TENANT } });
        await prisma.frameworkRequirement.deleteMany({ where: { framework: { key: FRAMEWORK } } });
        await prisma.framework.deleteMany({ where: { key: FRAMEWORK } });
        await prisma.task.deleteMany({ where: { tenantId: TENANT } });
        await prisma.vendor.deleteMany({ where: { tenantId: TENANT } });
        await prisma.finding.deleteMany({ where: { tenantId: TENANT } });
        await prisma.audit.deleteMany({ where: { tenantId: TENANT } });
        await prisma.controlAsset.deleteMany({ where: { tenantId: TENANT } });
        await prisma.riskControl.deleteMany({ where: { tenantId: TENANT } });
        await prisma.asset.deleteMany({ where: { tenantId: TENANT } });
        await prisma.risk.deleteMany({ where: { tenantId: TENANT } });
        await prisma.control.deleteMany({ where: { tenantId: TENANT } });
        await prisma.tenant.deleteMany({ where: { id: TENANT } });
        await prisma.user.deleteMany({ where: { id: USER } });
        await prisma.$disconnect();
    });

    it.each(flat(READS))('$domain: the $name is refused', async ({ domain, run }) => {
        expect(await statusOf(run, withDomainOff(domain))).toBe(403);
    });

    it.each(flat(WRITES))('$domain: the $name write is refused', async ({ domain, run }) => {
        expect(await statusOf(run, withDomainOff(domain))).toBe(403);
    });

    it.each(flat(ADMIN_ACTS))('$domain: the $name is refused to an administrator-based role', async ({ domain, run }) => {
        expect(await statusOf(run, withDomainOff(domain, 'ADMIN'))).toBe(403);
    });

    it.each(['OWNER', 'ADMIN'])('the built-in %s is refused no administrator act', async (role) => {
        const refused: string[] = [];
        for (const { domain, name, run } of flat(ADMIN_ACTS)) {
            if ((await statusOf(run, contextFor(role))) === 403) refused.push(`${domain}: ${name}`);
        }
        expect(refused).toEqual([]);
    });

    it.each(['OWNER', 'ADMIN', 'EDITOR', 'AUDITOR', 'READER', 'AI_ADMIN'])(
        'the built-in %s is refused no read',
        async (role) => {
            const refused: string[] = [];
            for (const { domain, name, run } of flat(READS)) {
                if ((await statusOf(run, contextFor(role))) === 403) refused.push(`${domain}: ${name}`);
            }
            expect(refused).toEqual([]);
        },
    );

    it.each(['OWNER', 'ADMIN', 'EDITOR'])('the built-in %s is refused no write', async (role) => {
        const refused: string[] = [];
        for (const { domain, name, run } of flat(WRITES)) {
            if ((await statusOf(run, contextFor(role))) === 403) refused.push(`${domain}: ${name}`);
        }
        expect(refused).toEqual([]);
    });

    describe('a record that carries another domain\'s rows', () => {
        const ids = { control: `c-${SUITE}`, risk: `r-${SUITE}`, asset: `a-${SUITE}`, audit: `au-${SUITE}` };

        beforeAll(async () => {
            const tenantId = TENANT;
            await prisma.control.create({ data: { id: ids.control, tenantId, name: 'Linked control' } });
            await prisma.risk.create({
                data: { id: ids.risk, tenantId, title: 'Risk', controls: { create: { controlId: ids.control } } },
            });
            await prisma.asset.create({
                data: { id: ids.asset, tenantId, name: 'Asset', type: 'SYSTEM', controls: { create: { controlId: ids.control } } },
            });
            await prisma.audit.create({ data: { id: ids.audit, tenantId, title: 'Audit' } });
            await prisma.finding.create({
                data: { tenantId, auditId: ids.audit, title: 'Finding', description: 'What was found', severity: 'HIGH', type: 'NONCONFORMITY' },
            });
        });

        it('leaves the linked controls out for a role without controls.view', async () => {
            const off = withDomainOff('controls');
            expect((await risk.getRisk(off, ids.risk)).controls).toEqual([]);
            expect((await asset.getAsset(off, ids.asset)).controls).toEqual([]);
            const editor = contextFor('EDITOR');
            expect((await risk.getRisk(editor, ids.risk)).controls).toHaveLength(1);
            expect((await asset.getAsset(editor, ids.asset)).controls).toHaveLength(1);
        });

        it('leaves the audit\'s findings out, rather than empty, for a role without findings.view', async () => {
            expect((await audit.getAudit(withDomainOff('findings'), ids.audit)).findings).toBeUndefined();
            expect((await audit.getAudit(contextFor('EDITOR'), ids.audit)).findings).toHaveLength(1);
        });
    });

    describe('a report or a picker that names several domains\' rows', () => {
        const DAY_MS = 86_400_000;
        let cycleId: string;
        const range = { from: new Date(Date.now() - 2 * DAY_MS), to: new Date(Date.now() + 2 * DAY_MS) };

        beforeAll(async () => {
            const tenantId = TENANT;
            const framework = await prisma.framework.create({ data: { key: FRAMEWORK, name: FRAMEWORK, version: '1' } });
            const requirement = await prisma.frameworkRequirement.create({
                data: { frameworkId: framework.id, code: 'R-1', title: 'Requirement' },
            });
            const unevidenced = await prisma.control.create({ data: { tenantId, name: 'Unevidenced control', code: 'K-1' } });
            await prisma.controlRequirementLink.create({
                data: { tenantId, controlId: unevidenced.id, requirementId: requirement.id },
            });
            await prisma.task.create({
                data: {
                    tenantId, title: 'Overdue task', controlId: unevidenced.id, createdByUserId: USER,
                    dueAt: new Date(Date.now() - DAY_MS),
                },
            });
            await prisma.asset.create({ data: { tenantId, name: 'Pickable asset', type: 'SYSTEM' } });
            await prisma.risk.create({ data: { tenantId, title: 'Pickable risk' } });
            await prisma.vendor.create({ data: { tenantId, name: 'Pickable vendor' } });
            await prisma.finding.create({
                data: {
                    tenantId, title: 'Dated finding', description: 'What was found', severity: 'HIGH',
                    type: 'NONCONFORMITY', dueDate: new Date(Date.now() + DAY_MS),
                },
            });
            const cycle = await prisma.auditCycle.create({
                data: { tenantId, frameworkKey: 'ISO27001', frameworkVersion: '2022', name: 'Cycle', createdByUserId: USER },
            });
            cycleId = cycle.id;
        });

        const report = (c: RequestContext) => frameworkCoverage.generateReadinessReport(c, FRAMEWORK);

        it('the framework readiness report lists controls and tasks only for a reader of each, and counts them for everybody', async () => {
            const full = await report(contextFor('READER'));
            expect(full.controlsMissingEvidence.map((c) => c.name)).toEqual(['Unevidenced control']);
            expect(full.overdueTasks.map((t) => t.taskTitle)).toEqual(['Overdue task']);

            const noControls = await report(withDomainOff('controls'));
            expect(noControls.controlsMissingEvidence).toEqual([]);
            expect(noControls.notApplicableControls).toEqual([]);
            expect(noControls.overdueTasks).toHaveLength(1);
            expect(noControls.summary).toEqual(full.summary);

            const noTasks = await report(withDomainOff('tasks'));
            expect(noTasks.overdueTasks).toEqual([]);
            expect(noTasks.controlsMissingEvidence).toHaveLength(1);
            expect(noTasks.summary).toEqual(full.summary);
        });

        it('the report\'s file says how many rows it does not list', async () => {
            const csvFor = async (c: RequestContext) =>
                ((await frameworkCoverage.exportReadinessReport(c, FRAMEWORK, 'csv')) as { csv: string }).csv;
            const off = await csvFor(withDomainOff('controls'));
            expect(off).toContain('1 not listed');
            expect(off).not.toContain('K-1,Unevidenced control');
            const full = await csvFor(contextFor('READER'));
            expect(full).not.toContain('not listed');
            expect(full).toContain('Unevidenced control');
        });

        it('an audit cycle\'s readiness names controls and tasks only for a reader of each, and scores the same', async () => {
            const typesFor = async (c: RequestContext) => {
                const result = await auditReadiness.scoreReadiness(c, cycleId);
                return { result, types: new Set(result.gaps.map((g) => g.type)) };
            };
            const full = await typesFor(contextFor('READER'));
            expect(full.types.has('MISSING_EVIDENCE')).toBe(true);
            expect(full.types.has('OVERDUE_TASK')).toBe(true);
            expect(full.result.gapsNotListed).toBeUndefined();

            const noControls = await typesFor(withDomainOff('controls'));
            expect(noControls.types.has('MISSING_EVIDENCE')).toBe(false);
            expect(noControls.types.has('OVERDUE_TASK')).toBe(true);

            const noTasks = await typesFor(withDomainOff('tasks'));
            expect(noTasks.types.has('OVERDUE_TASK')).toBe(false);
            expect(noTasks.types.has('MISSING_EVIDENCE')).toBe(true);

            for (const { result } of [noControls, noTasks]) {
                expect(result.score).toBe(full.result.score);
                expect(result.breakdown).toEqual(full.result.breakdown);
                expect(result.gaps.length + (result.gapsNotListed ?? 0)).toBe(full.result.gaps.length);
            }
            const { csv } = await auditReadiness.exportControlGapsCsv(withDomainOff('controls'), cycleId);
            expect(csv).toContain('NOT_LISTED');
            expect(csv).not.toContain('Unevidenced control');
        });

        it('the recorded readiness counts every gap, whoever opened the page', async () => {
            const full = await auditReadiness.scoreReadiness(contextFor('READER'), cycleId);
            const shown = await auditReadiness.computeReadiness(withDomainOff('controls'), cycleId);
            const snapshot = await prisma.readinessSnapshot.findFirstOrThrow({ where: { tenantId: TENANT, auditCycleId: cycleId } });
            expect(shown.gaps.length).toBeLessThan(full.gaps.length);
            expect(snapshot.gapCount).toBe(full.gaps.length);
        });

        it.each([
            ['ASSET', 'assets', 'Pickable asset'],
            ['VENDOR', 'vendors', 'Pickable vendor'],
            ['RISK', 'risks', 'Pickable risk'],
        ] as const)('the continuity picker offers no %s to a role without %s.view', async (type, domain, label) => {
            const labels = async (c: RequestContext) => (await bia.listBiaDependencyOptions(c, type)).map((o) => o.label);
            expect(await labels(contextFor('READER'))).toContain(label);
            expect(await labels(withDomainOff(domain))).toEqual([]);
        });

        it('the calendar shows a finding\'s due date to a reader of findings', async () => {
            const read = (c: RequestContext) => calendar.getComplianceCalendarEvents(c, range);
            const titles = async (c: RequestContext) => (await read(c)).events.map((e) => e.entityName);
            expect(await titles(contextFor('READER'))).toContain('Dated finding');
            expect(await titles(withDomainOff('findings'))).not.toContain('Dated finding');
            expect((await read(withDomainOff('findings'))).omittedSources).toContain('finding');
            expect(await titles(withDomainOff('audits'))).toContain('Dated finding');
        });
    });
});
