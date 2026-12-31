/**
 * The 2,000-edge mapping read behind inherited coverage, at and past its cap,
 * against a real database.
 *
 * `loadInheritedCoverage` (`services/inherited-requirement-coverage.ts`) reads
 * one past `MAPPING_EDGE_CAP` and reports `truncated`. A flag is only worth
 * anything if the reports built from the read carry it, so this suite drives
 * 2,001 edges into one requirement and asserts the flag reaches every consumer:
 *
 *   - the Frameworks list's hint (`summariseInheritedReach`), which counted a
 *     cut framework report as whole;
 *   - per-agent coverage (`computeAgentRiskCoverage`), the tenant matrix
 *     (`computeTenantAgentRiskCoverage`) and the ASI report built on it.
 *
 * And the other two bounds the Frameworks list names, over real rows: a
 * framework with 2,001 requirements, and a thirteenth framework the hint could
 * be worked out for. The last tests take the boundary itself, 1,999, 2,000 and
 * 2,001 edges, through this read and through the evidence-gap projection, which
 * bounds the same table with the same cap.
 *
 * It also pins the two properties of the read itself: the cut keeps the edges
 * with the LOWEST ids (the read orders by id), and the temporal window is
 * judged at the instant the caller passes, so a later instant drops an edge
 * whose `validTo` has passed.
 *
 * Every framework here is synthetic and GLOBAL (resetDatabase truncates the
 * catalogue); ids are explicit and zero-padded so their order is the order the
 * assertions mean.
 */
import { MembershipStatus, PrismaClient, Role } from '@prisma/client';

import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient, resetDatabase } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { runInTenantContext } from '@/lib/db-context';
import {
    loadFrameworkCatalogue,
    loadInheritedCoverage,
    MAPPING_EDGE_CAP,
} from '@/app-layer/services/inherited-requirement-coverage';
import { computeInheritedCoverage, summariseInheritedReach } from '@/app-layer/usecases/framework';
import {
    computeAgentRiskCoverage,
    computeTenantAgentRiskCoverage,
} from '@/app-layer/usecases/agent-coverage';
import { projectEvidenceGaps } from '@/app-layer/services/evidence-gap-projection';
import { INHERITED_REACH_CANDIDATE_CAP, INHERITED_REQUIREMENT_CAP } from '@/lib/inherited-reach-bounds';
import { createRegisteredAgent } from '@/app-layer/usecases/agent-registry';
import { buildAsiCoverageReport } from '@/app-layer/usecases/agent-governance-reports';

const prisma: PrismaClient = prismaTestClient();
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

const TENANT = 'edgecap-tenant';
const TENANTS = [TENANT];
const ASI_LIBRARY_URN = 'urn:inflect:library:owasp-agentic-top10';

/** One past the cap: the smallest population a capped read must report as cut. */
const EDGE_COUNT = MAPPING_EDGE_CAP + 1;
const pad = (i: number) => String(i).padStart(5, '0');
const sourceId = (i: number) => `edgecap-src-${pad(i)}`;
const sourceCode = (i: number) => `S${pad(i)}`;

let userId = '';
let agentId = '';
let clockRequirementId = '';
/** The instant every "now" in this suite is measured from. */
const T0 = new Date();
const DAY = 24 * 60 * 60 * 1000;

const ctx = () => makeRequestContext('OWNER', { tenantId: TENANT, tenantSlug: TENANT, userId });

async function clearOwnRows(): Promise<void> {
    const t = { tenantId: { in: TENANTS } };
    await prisma.registeredAgent.deleteMany({ where: t });
    await prisma.aiSystem.deleteMany({ where: t });
    for (const table of ['EvidenceControlLink', 'Evidence', 'ControlRequirementLink', 'Control']) {
        await prisma.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = ANY($1::text[])`, TENANTS);
    }
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, TENANTS);
    });
    await prisma.user.deleteMany({ where: { emailHash: hashForLookup(`owner@${TENANT}.test`) } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
}

async function framework(key: string, sourceUrn: string) {
    return prisma.framework.create({
        data: { key, name: `Framework ${key}`, version: '1', kind: 'INDUSTRY_STANDARD', sourceUrn },
    });
}

describeFn('inherited coverage past the mapping-edge cap', () => {
    beforeAll(async () => {
        await resetDatabase(prisma);
        await clearOwnRows();

        const src = await framework('EDGECAP-SRC', 'urn:test:edgecap-src');
        const tgt = await framework('EDGECAP-TGT', 'urn:test:edgecap-tgt');
        const clk = await framework('EDGECAP-CLK', 'urn:test:edgecap-clk');
        const asi = await framework('OWASP-ASI', ASI_LIBRARY_URN);

        await prisma.frameworkRequirement.createMany({
            data: Array.from({ length: EDGE_COUNT }, (_, i) => ({
                id: sourceId(i),
                frameworkId: src.id,
                code: sourceCode(i),
                title: `Source ${i}`,
                sortOrder: i,
            })),
        });
        const target = await prisma.frameworkRequirement.create({
            data: { frameworkId: tgt.id, code: 'T1', title: 'Target', sortOrder: 0 },
        });
        const clock = await prisma.frameworkRequirement.create({
            data: { frameworkId: clk.id, code: 'C1', title: 'Clocked target', sortOrder: 0 },
        });
        clockRequirementId = clock.id;
        const asi01 = await prisma.frameworkRequirement.create({
            data: { frameworkId: asi.id, code: 'ASI01', title: 'Goal hijack', sortOrder: 0 },
        });

        const toTgt = await prisma.requirementMappingSet.create({
            data: { sourceFrameworkId: src.id, targetFrameworkId: tgt.id, name: 'src→tgt' },
        });
        const toAsi = await prisma.requirementMappingSet.create({
            data: { sourceFrameworkId: src.id, targetFrameworkId: asi.id, name: 'src→asi' },
        });
        const toClk = await prisma.requirementMappingSet.create({
            data: { sourceFrameworkId: src.id, targetFrameworkId: clk.id, name: 'src→clk' },
        });

        // 2,001 live edges into ONE target requirement, ids ordered with the
        // source index, so the edge the cut drops is the one from S02000.
        for (const [prefix, setId, targetId] of [
            ['edgecap-mt', toTgt.id, target.id],
            ['edgecap-ma', toAsi.id, asi01.id],
        ] as const) {
            await prisma.requirementMapping.createMany({
                data: Array.from({ length: EDGE_COUNT }, (_, i) => ({
                    id: `${prefix}-${pad(i)}`,
                    mappingSetId: setId,
                    sourceRequirementId: sourceId(i),
                    targetRequirementId: targetId,
                    strength: 'INTERSECT' as const,
                })),
            });
        }

        // Three edges into the clocked target, well under the cap. The one from
        // S00001 retires a day after T0.
        await prisma.requirementMapping.createMany({
            data: [0, 1, 2].map((i) => ({
                id: `edgecap-mc-${pad(i)}`,
                mappingSetId: toClk.id,
                sourceRequirementId: sourceId(i),
                targetRequirementId: clock.id,
                strength: 'INTERSECT' as const,
                validTo: i === 1 ? new Date(T0.getTime() + DAY) : null,
            })),
        });

        await prisma.tenant.create({ data: { id: TENANT, name: TENANT, slug: TENANT } });
        const email = `owner@${TENANT}.test`;
        const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } });
        userId = user.id;
        await prisma.tenantMembership.create({
            data: { tenantId: TENANT, userId, role: Role.OWNER, status: MembershipStatus.ACTIVE },
        });

        // One control on the first source requirement: inside the cut, so the
        // tenant genuinely reaches the targets and the hint has a count.
        const control = await prisma.control.create({
            data: { tenantId: TENANT, code: 'EC-1', name: 'Control EC-1', status: 'IMPLEMENTED' },
        });
        await prisma.controlRequirementLink.create({
            data: { tenantId: TENANT, controlId: control.id, requirementId: sourceId(0) },
        });

        const aiSystem = await prisma.aiSystem.create({
            data: { tenantId: TENANT, name: 'Edge-cap agent host', ownerUserId: userId },
        });
        const agent = await createRegisteredAgent(ctx(), {
            aiSystemId: aiSystem.id,
            name: 'Edge-cap agent',
            autonomyLevel: 3,
            dataAccessScope: 'READ_TENANT_DATA',
            reversibility: 'REVERSIBLE',
            provenance: 'FIRST_PARTY',
            ownerUserId: userId,
        });
        agentId = agent.id;
    });

    afterAll(async () => {
        await clearOwnRows();
        await resetDatabase(prisma);
        await prisma.$disconnect();
    });

    it('reports a read past the cap as truncated, keeping the lowest-id edges', async () => {
        const report = await computeInheritedCoverage(ctx(), 'EDGECAP-TGT');

        expect(report.truncated).toBe(true);
        expect(report.truncatedBy).toEqual(['MAPPING_EDGES']);
        // The read itself, through the same loader the report used.
        const result = await runInTenantContext(ctx(), async (db) => {
            const catalogue = await loadFrameworkCatalogue(db);
            const tgtRow = await db.frameworkRequirement.findFirstOrThrow({ where: { code: 'T1' } });
            return loadInheritedCoverage(db, ctx(), catalogue, [{ key: 't1', requirementIds: [tgtRow.id] }]);
        });
        expect(result.truncated).toBe(true);
        const codes = (result.routes.get('t1') ?? []).map((r) => r.requirementCode);
        expect(codes).toHaveLength(MAPPING_EDGE_CAP);
        // Deterministic cut: the highest-id edge (from the last source) is the
        // one left out, and the lowest is kept.
        expect(codes).toContain(sourceCode(0));
        expect(codes).not.toContain(sourceCode(EDGE_COUNT - 1));
    });

    it('carries a cut framework report into the Frameworks list hint', async () => {
        const summary = await summariseInheritedReach(ctx(), {
            'EDGECAP-SRC': { mapped: 1, total: EDGE_COUNT },
            'EDGECAP-TGT': { mapped: 0, total: 1 },
        });

        // One candidate, so the candidate cap cut nothing: the flag can only
        // have come from the framework report itself.
        expect(summary.reach).toEqual({ 'EDGECAP-TGT': 1 });
        expect(summary.truncated).toBe(true);
        // And it names the bound that fired, so the banner can say which.
        expect(summary.truncatedBy).toEqual(['MAPPING_EDGES']);
    });

    it('leaves the hint whole when the counted report was not cut', async () => {
        const summary = await summariseInheritedReach(ctx(), {
            'EDGECAP-SRC': { mapped: 1, total: EDGE_COUNT },
            'EDGECAP-CLK': { mapped: 0, total: 1 },
        });

        expect(summary.reach).toEqual({ 'EDGECAP-CLK': 1 });
        expect(summary.truncated).toBe(false);
        expect(summary.truncatedBy).toEqual([]);
    });

    it('carries the cut into per-agent and tenant agent coverage', async () => {
        const perAgent = await computeAgentRiskCoverage(ctx(), agentId);
        expect(perAgent.frameworkInstalled).toBe(true);
        expect(perAgent.truncated).toBe(true);

        const tenant = await computeTenantAgentRiskCoverage(ctx());
        expect(tenant.truncated).toBe(true);
        expect(tenant.agents.map((a) => a.truncated)).toEqual([true]);

        const asiReport = await buildAsiCoverageReport(ctx());
        expect(asiReport.truncated).toBe(true);
        // Which bound fired: the mapping edges, not the agent rows (one agent),
        // so the page and the pack document say so in the right words.
        expect(asiReport.body.mappingEdgesTruncated).toBe(true);
        expect(asiReport.body.agentsTruncated).toBe(false);
    });

    it('judges the mapping window at the instant the caller passes', async () => {
        const read = (now: Date) =>
            runInTenantContext(ctx(), async (db) => {
                const catalogue = await loadFrameworkCatalogue(db);
                return loadInheritedCoverage(
                    db,
                    ctx(),
                    catalogue,
                    [{ key: 'c1', requirementIds: [clockRequirementId] }],
                    now,
                );
            });

        const atT0 = await read(T0);
        expect(atT0.truncated).toBe(false);
        expect((atT0.routes.get('c1') ?? []).map((r) => r.requirementCode).sort()).toEqual(
            [sourceCode(0), sourceCode(1), sourceCode(2)],
        );

        const later = await read(new Date(T0.getTime() + 2 * DAY));
        expect((later.routes.get('c1') ?? []).map((r) => r.requirementCode).sort()).toEqual(
            [sourceCode(0), sourceCode(2)],
        );

        // The usecase threads the same instant.
        const reportLater = await computeInheritedCoverage(ctx(), 'EDGECAP-CLK', {
            now: new Date(T0.getTime() + 2 * DAY),
        });
        expect(reportLater.requirements[0]?.routes.map((r) => r.requirementCode).sort()).toEqual(
            [sourceCode(0)],
        );
    });

    it('reports a framework with more requirements than the cap, and names that bound', async () => {
        expect(EDGE_COUNT).toBe(INHERITED_REQUIREMENT_CAP + 1);
        const report = await computeInheritedCoverage(ctx(), 'EDGECAP-SRC');
        expect(report.truncated).toBe(true);
        expect(report.truncatedBy).toEqual(['REQUIREMENTS']);
        expect(report.total).toBe(INHERITED_REQUIREMENT_CAP);
    });

    it('works the hint out for twelve frameworks, and names the bound when a thirteenth qualifies', async () => {
        const src = await prisma.framework.findFirstOrThrow({ where: { key: 'EDGECAP-SRC' } });
        const keys: string[] = [];
        for (let i = 0; i <= INHERITED_REACH_CANDIDATE_CAP; i++) {
            const fw = await framework(`EDGECAP-CAND-${pad(i)}`, `urn:test:edgecap-cand-${i}`);
            keys.push(fw.key);
            const requirement = await prisma.frameworkRequirement.create({
                data: { frameworkId: fw.id, code: 'R1', title: 'Candidate', sortOrder: 0 },
            });
            const set = await prisma.requirementMappingSet.create({
                data: { sourceFrameworkId: src.id, targetFrameworkId: fw.id, name: `src→${fw.key}` },
            });
            await prisma.requirementMapping.create({
                data: {
                    mappingSetId: set.id,
                    sourceRequirementId: sourceId(0),
                    targetRequirementId: requirement.id,
                    strength: 'INTERSECT',
                },
            });
        }
        const summary = (count: number) =>
            summariseInheritedReach(ctx(), {
                'EDGECAP-SRC': { mapped: 1, total: EDGE_COUNT },
                ...Object.fromEntries(keys.slice(0, count).map((key) => [key, { mapped: 0, total: 1 }])),
            });

        const atTheCap = await summary(INHERITED_REACH_CANDIDATE_CAP);
        expect(Object.keys(atTheCap.reach)).toHaveLength(INHERITED_REACH_CANDIDATE_CAP);
        expect(atTheCap.truncatedBy).toEqual([]);

        const past = await summary(INHERITED_REACH_CANDIDATE_CAP + 1);
        expect(past.truncatedBy).toEqual(['CANDIDATE_FRAMEWORKS']);
        expect(Object.keys(past.reach)).toHaveLength(INHERITED_REACH_CANDIDATE_CAP);
        expect(past.reach).not.toHaveProperty(keys[INHERITED_REACH_CANDIDATE_CAP]);
    });

    it('the evidence-gap projection is whole at 1,999 and 2,000 edges and claims nothing at 2,001', async () => {
        // The same table read the other way: the edges LEAVING what a control
        // is linked to, so one requirement maps onto every EDGECAP-SRC one.
        const hub = await framework('EDGECAP-HUB', 'urn:test:edgecap-hub');
        const src = await prisma.framework.findFirstOrThrow({ where: { key: 'EDGECAP-SRC' } });
        const from = await prisma.frameworkRequirement.create({
            data: { frameworkId: hub.id, code: 'H1', title: 'Hub', sortOrder: 0 },
        });
        const set = await prisma.requirementMappingSet.create({
            data: { sourceFrameworkId: hub.id, targetFrameworkId: src.id, name: 'hub→src' },
        });
        const edges = (start: number, end: number) =>
            prisma.requirementMapping.createMany({
                data: Array.from({ length: end - start }, (_, i) => ({
                    id: `edgecap-mh-${pad(start + i)}`,
                    mappingSetId: set.id,
                    sourceRequirementId: from.id,
                    targetRequirementId: sourceId(start + i),
                    strength: 'SUBSET' as const,
                })),
            });
        const control = await prisma.control.create({
            data: { tenantId: TENANT, code: 'EC-2', name: 'Control EC-2', status: 'IMPLEMENTED' },
        });
        await prisma.controlRequirementLink.create({
            data: { tenantId: TENANT, controlId: control.id, requirementId: from.id },
        });
        const evidence = await prisma.evidence.create({
            data: {
                tenantId: TENANT, type: 'TEXT', title: 'lapses', status: 'APPROVED',
                retentionUntil: new Date(T0.getTime() + DAY),
            },
        });
        await prisma.evidenceControlLink.create({
            data: { tenantId: TENANT, evidenceId: evidence.id, controlId: control.id },
        });
        // No caps passed: these are the production ones.
        const project = () => projectEvidenceGaps(ctx(), { horizonDays: 30, now: T0 });

        await edges(0, MAPPING_EDGE_CAP - 1);
        for (const count of [MAPPING_EDGE_CAP - 1, MAPPING_EDGE_CAP]) {
            if (count === MAPPING_EDGE_CAP) await edges(count - 1, count);
            const p = await project();
            if (p.status !== 'COMPLETE') throw new Error(`expected COMPLETE at ${count}, got ${p.status}`);
            expect(p.requirements.filter((r) => r.via === 'INHERITED')).toHaveLength(count);
        }
        await edges(MAPPING_EDGE_CAP, EDGE_COUNT);
        expect(await project()).toMatchObject({
            status: 'INCOMPLETE',
            truncatedReads: ['mappingEdges'],
            controls: [],
            requirements: [],
        });
    });

    // LAST: it takes edges out of the fixture the tests above share.
    it('inherited coverage is whole at exactly the cap and one below it', async () => {
        for (const count of [MAPPING_EDGE_CAP, MAPPING_EDGE_CAP - 1]) {
            await prisma.requirementMapping.delete({ where: { id: `edgecap-mt-${pad(count)}` } });
            const target = { targetRequirement: { framework: { key: 'EDGECAP-TGT' } } };
            expect(await prisma.requirementMapping.count({ where: target })).toBe(count);
            const report = await computeInheritedCoverage(ctx(), 'EDGECAP-TGT');
            expect([report.truncated, report.truncatedBy]).toEqual([false, []]);
        }
    });
});
