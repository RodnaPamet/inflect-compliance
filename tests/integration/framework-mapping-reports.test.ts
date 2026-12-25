/**
 * The framework page's two mapping reports, end to end against a real
 * database: a requirement's traceability (`traceRequirement`) and "Compare
 * with…" (`compareFrameworks`), the only surfaces of the mapping walk's
 * `depthLimited` marker.
 *
 * A synthetic catalogue, so the depth is the test's own: five frameworks
 * MDR-F0 … MDR-F4 of one requirement each, mapped in a chain
 * F0 → F1 → F2 → F3 → F4 (EQUAL). The walk stops at 3 hops, so from F0 it
 * reaches F1, F2 and F3 and sees F4 one hop further: `depthLimited`.
 * MDR-F1S is F1's SEEDED twin (same family urn, its own key and row).
 *
 * Beside it, two more pieces of catalogue:
 *   MDR-NIS2 / MDR-NIS2-LIB  the two NIS2 representations, whose codes differ
 *      (`Art.21(2)(a)` against `NIS2-RM`), with a framework
 *      mapped in (MDR-N-IN) and one mapped out to (MDR-N-OUT);
 *   MDR-WIDE  a framework of 100 requirements fanning out to MDR-WIDE-MID and
 *      on to MDR-WIDE-T, for the number of reads one comparison makes.
 *
 * Tenants, each isolating one claim:
 *   A  a control on F3's requirement: the trace names it, the comparison
 *      names it.
 *   B  a control on F1's SEEDED row only: the trace of F0 lands on F1's
 *      library row and still names B's control (the family collapse).
 *   C  nothing: no tenant's control leaks in.
 */
import { MembershipStatus, PrismaClient, Role, type MappingStrength } from '@prisma/client';

import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient, resetDatabase } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { compareFrameworks, traceRequirement } from '@/app-layer/usecases/framework';
import { NIS2_FAMILY_URN } from '@/app-layer/domain/mapping-report-alignment';
import { DEFAULT_MAX_DEPTH, resolveMappingBatch } from '@/app-layer/services/mapping-resolution';
import { createDbEdgeLoader, preloadMappingEdges } from '@/app-layer/usecases/gap-analysis';
import { RequirementMappingRepository } from '@/app-layer/repositories/RequirementMappingRepository';
import { runInGlobalContext } from '@/lib/db-context';
import { MAPPING_WALK_MAX_DEPTH } from '@/lib/mapping-report-bounds';

const prisma: PrismaClient = prismaTestClient();
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(60_000);

const KEYS = ['MDR-F0', 'MDR-F1', 'MDR-F2', 'MDR-F3', 'MDR-F4'];
const SEED_TWIN = 'MDR-F1S';
const F1_URN = 'urn:inflect:test:mdr-f1';
const NIS2 = 'MDR-NIS2';
const NIS2_LIB = 'MDR-NIS2-LIB';
const WIDE = ['MDR-WIDE', 'MDR-WIDE-MID', 'MDR-WIDE-T'];
const NARROW = 'MDR-NARROW';
const N_IN = 'MDR-N-IN';
const N_OUT = 'MDR-N-OUT';
const EXTRA_KEYS = [NIS2, NIS2_LIB, N_IN, N_OUT, ...WIDE, NARROW];
const TA = 'mdr-tenant-a';
const TB = 'mdr-tenant-b';
const TC = 'mdr-tenant-c';
const TENANTS = [TA, TB, TC];
const userIds: Record<string, string> = {};
const reqId: Record<string, string> = {};

const ctxFor = (tenantId: string) =>
    makeRequestContext('READER', { tenantId, tenantSlug: tenantId, userId: userIds[tenantId] });

async function linkControl(tenantId: string, code: string, requirementId: string) {
    const control = await prisma.control.create({
        data: { tenantId, code, name: `Control ${code}`, status: 'IMPLEMENTED' },
    });
    await prisma.controlRequirementLink.create({ data: { tenantId, controlId: control.id, requirementId } });
}

async function clearOwnRows() {
    const t = { tenantId: { in: TENANTS } };
    await prisma.controlRequirementLink.deleteMany({ where: t });
    await prisma.control.deleteMany({ where: t });
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, TENANTS);
    });
    await prisma.user.deleteMany({
        where: { emailHash: { in: TENANTS.map((tid) => hashForLookup(`owner@${tid}.test`)) } },
    });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    const fws = await prisma.framework.findMany({ where: { key: { in: [...KEYS, SEED_TWIN, ...EXTRA_KEYS] } }, select: { id: true } });
    const ids = fws.map((f) => f.id);
    await prisma.requirementMappingSet.deleteMany({
        where: { OR: [{ sourceFrameworkId: { in: ids } }, { targetFrameworkId: { in: ids } }] },
    });
    await prisma.frameworkRequirement.deleteMany({ where: { frameworkId: { in: ids } } });
    await prisma.framework.deleteMany({ where: { id: { in: ids } } });
}

describeFn('the framework page\u2019s mapping reports', () => {
    beforeAll(async () => {
        await resetDatabase(prisma);
        await clearOwnRows();

        const fwIds: Record<string, string> = {};
        for (const key of [...KEYS, SEED_TWIN]) {
            const fw = await prisma.framework.create({
                data: {
                    key,
                    name: `Framework ${key}`,
                    version: '1',
                    kind: 'INDUSTRY_STANDARD',
                    sourceUrn: key === 'MDR-F1' || key === SEED_TWIN ? F1_URN : null,
                },
            });
            fwIds[key] = fw.id;
            const req = await prisma.frameworkRequirement.create({
                data: { frameworkId: fw.id, code: 'R-1', title: `Requirement of ${key}`, sortOrder: 0 },
            });
            reqId[key] = req.id;
        }
        for (let i = 0; i < KEYS.length - 1; i++) {
            const set = await prisma.requirementMappingSet.create({
                data: { sourceFrameworkId: fwIds[KEYS[i]], targetFrameworkId: fwIds[KEYS[i + 1]], name: `${KEYS[i]} to ${KEYS[i + 1]}` },
            });
            await prisma.requirementMapping.create({
                data: {
                    mappingSetId: set.id,
                    sourceRequirementId: reqId[KEYS[i]],
                    targetRequirementId: reqId[KEYS[i + 1]],
                    strength: 'EQUAL',
                },
            });
        }

        // Requirement ids are explicit here (`<key>|<code>`), so an edge names its ends.
        const addFramework = async (key: string, sourceUrn: string | null, codes: string[]) => {
            const fw = await prisma.framework.create({
                data: { key, name: `Framework ${key}`, version: '1', kind: 'INDUSTRY_STANDARD', sourceUrn },
            });
            fwIds[key] = fw.id;
            await prisma.frameworkRequirement.createMany({
                data: codes.map((code, i) => ({
                    id: `${key}|${code}`, frameworkId: fw.id, code, title: `${code} of ${key}`, sortOrder: i,
                })),
            });
        };
        const addMappings = async (source: string, target: string, edges: [string, string, MappingStrength][]) => {
            const set = await prisma.requirementMappingSet.create({
                data: { sourceFrameworkId: fwIds[source], targetFrameworkId: fwIds[target], name: `${source} to ${target}` },
            });
            await prisma.requirementMapping.createMany({
                data: edges.map(([sourceRequirementId, targetRequirementId, strength]) => ({
                    mappingSetId: set.id, sourceRequirementId, targetRequirementId, strength,
                })),
            });
        };
        await addFramework(NIS2, NIS2_FAMILY_URN, ['Art.21(2)(a)', 'Art.23(1)', 'Art.23(2)', 'Art.25']);
        await addFramework(NIS2_LIB, NIS2_FAMILY_URN, ['NIS2-RM', 'NIS2-RE']);
        await addFramework(N_IN, null, ['IN-1']);
        await addFramework(N_OUT, null, ['OUT-RISK', 'OUT-REPORT']);
        await addMappings(NIS2_LIB, N_OUT, [
            [`${NIS2_LIB}|NIS2-RM`, `${N_OUT}|OUT-RISK`, 'INTERSECT'],
            [`${NIS2_LIB}|NIS2-RE`, `${N_OUT}|OUT-REPORT`, 'INTERSECT'],
        ]);
        await addMappings(N_IN, NIS2_LIB, [
            [`${N_IN}|IN-1`, `${NIS2_LIB}|NIS2-RM`, 'INTERSECT'],
            [`${N_IN}|IN-1`, `${NIS2_LIB}|NIS2-RE`, 'EQUAL'],
        ]);

        const codes = (n: number) => Array.from({ length: n }, (_, i) => `W-${String(i).padStart(3, '0')}`);
        await addFramework(NARROW, null, codes(10));
        await addFramework(WIDE[0], null, codes(100));
        await addFramework(WIDE[1], null, codes(100));
        await addFramework(WIDE[2], null, codes(100));
        const parallel = (source: string, target: string, n: number): [string, string, MappingStrength][] =>
            codes(n).map((c) => [`${source}|${c}`, `${target}|${c}`, 'EQUAL']);
        await addMappings(NARROW, WIDE[1], parallel(NARROW, WIDE[1], 10));
        await addMappings(WIDE[0], WIDE[1], parallel(WIDE[0], WIDE[1], 100));
        await addMappings(WIDE[1], WIDE[2], parallel(WIDE[1], WIDE[2], 100));

        for (const tenantId of TENANTS) {
            await prisma.tenant.create({ data: { id: tenantId, name: tenantId, slug: tenantId } });
            const email = `owner@${tenantId}.test`;
            const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } });
            await prisma.tenantMembership.create({
                data: { tenantId, userId: user.id, role: Role.READER, status: MembershipStatus.ACTIVE },
            });
            userIds[tenantId] = user.id;
        }
        await linkControl(TA, 'A-F3', reqId['MDR-F3']);
        await linkControl(TB, 'B-F1-SEED', reqId[SEED_TWIN]);
        await linkControl(TB, 'B-NIS2-RISK', `${NIS2}|Art.21(2)(a)`);
        await linkControl(TB, 'B-NIS2-72H', `${NIS2}|Art.23(2)`);
    });

    afterAll(async () => {
        await clearOwnRows();
        await resetDatabase(prisma);
        await prisma.$disconnect();
    });

    it('stops at the same depth the page names', () => {
        expect(MAPPING_WALK_MAX_DEPTH).toBe(DEFAULT_MAX_DEPTH);
    });

    describe('traceability', () => {
        it('lists where a requirement leads, by route, and marks the walk cut at its depth', async () => {
            const report = await traceRequirement(ctxFor(TA), 'MDR-F0', 'R-1');

            expect(report.findings.map((f) => [f.frameworkKey, f.depth, f.isDirect, f.strength])).toEqual([
                ['MDR-F1', 1, true, 'EQUAL'],
                ['MDR-F2', 2, false, 'EQUAL'],
                ['MDR-F3', 3, false, 'EQUAL'],
            ]);
            expect(report.depthLimited).toBe(true);
            expect(report.maxDepth).toBe(3);
            expect(report.truncated).toBe(false);
            expect(report.truncatedBy).toEqual([]);
        });

        it('does not mark a walk that ended before its depth bound', async () => {
            const report = await traceRequirement(ctxFor(TA), 'MDR-F2', 'R-1');
            expect(report.findings.map((f) => f.frameworkKey)).toEqual(['MDR-F3', 'MDR-F4']);
            expect(report.depthLimited).toBe(false);
        });

        it('names the tenant\u2019s own controls, and no other tenant\u2019s', async () => {
            const a = await traceRequirement(ctxFor(TA), 'MDR-F0', 'R-1');
            const c = await traceRequirement(ctxFor(TC), 'MDR-F0', 'R-1');

            expect(Object.fromEntries(a.findings.map((f) => [f.frameworkKey, f.controls.map((x) => x.code)]))).toEqual({
                'MDR-F1': [],
                'MDR-F2': [],
                'MDR-F3': ['A-F3'],
            });
            expect(c.findings.flatMap((f) => f.controls)).toEqual([]);
        });

        it('finds a control on the other representation of a target framework', async () => {
            const b = await traceRequirement(ctxFor(TB), 'MDR-F0', 'R-1');
            const f1 = b.findings.find((f) => f.frameworkKey === 'MDR-F1')!;
            expect(f1.controls.map((x) => x.code)).toEqual(['B-F1-SEED']);
        });

        it('walks from the other representation of the requirement itself', async () => {
            // The seeded twin carries no mapping edge of its own.
            const report = await traceRequirement(ctxFor(TA), SEED_TWIN, 'R-1');
            expect(report.findings.map((f) => f.frameworkKey)).toEqual(['MDR-F2', 'MDR-F3', 'MDR-F4']);
            // Never a path back into its own family.
            expect(report.findings.some((f) => f.frameworkKey === 'MDR-F1')).toBe(false);
        });

        it('traces a NIS2 article through the library row that covers it', async () => {
            const risk = await traceRequirement(ctxFor(TA), NIS2, 'Art.21(2)(a)');
            expect(risk.findings.map((f) => [f.frameworkKey, f.requirementCode, f.strength])).toEqual([
                [N_OUT, 'OUT-RISK', 'INTERSECT'],
            ]);
            // One of several articles under NIS2-RE: an overlap with the whole
            // of incident reporting does not say it is with this part.
            const early = await traceRequirement(ctxFor(TA), NIS2, 'Art.23(1)');
            expect(early.findings.map((f) => [f.requirementCode, f.strength, f.confidence])).toEqual([
                ['OUT-REPORT', 'RELATED', 'INFORMATIONAL'],
            ]);
            // The library has no row for this one, so nothing leads from it.
            const standards = await traceRequirement(ctxFor(TA), NIS2, 'Art.25');
            expect(standards.findings).toEqual([]);
        });

        it('names controls held on the NIS2 articles a library row covers', async () => {
            const b = await traceRequirement(ctxFor(TB), N_IN, 'IN-1');
            expect(Object.fromEntries(b.findings
                .filter((f) => f.frameworkKey === NIS2_LIB)
                .map((f) => [f.requirementCode, f.controls.map((c) => c.code)]))).toEqual({
                'NIS2-RM': ['B-NIS2-RISK'],
                'NIS2-RE': ['B-NIS2-72H'],
            });
        });

        it('reads as nothing to trace when no mapping leads anywhere', async () => {
            const report = await traceRequirement(ctxFor(TA), 'MDR-F4', 'R-1');
            expect(report.findings).toEqual([]);
            expect(report.depthLimited).toBe(false);
        });

        it('answers an unknown framework or requirement 404', async () => {
            await expect(traceRequirement(ctxFor(TA), 'MDR-NOPE', 'R-1')).rejects.toMatchObject({ status: 404 });
            await expect(traceRequirement(ctxFor(TA), 'MDR-F0', 'NOPE')).rejects.toMatchObject({ status: 404 });
        });

        it('is refused to a role without frameworks.view', async () => {
            const ctx = ctxFor(TA);
            ctx.appPermissions.frameworks.view = false;
            await expect(traceRequirement(ctx, 'MDR-F0', 'R-1')).rejects.toMatchObject({ status: 403 });
        });
    });

    describe('compare with…', () => {
        it('reads a framework past the depth bound as not reached, and says the walk was cut', async () => {
            const report = await compareFrameworks(ctxFor(TA), 'MDR-F0', 'MDR-F4');

            expect(report.total).toBe(1);
            expect(report.entries.map((e) => [e.code, e.status])).toEqual([['R-1', 'NOT_COVERED']]);
            expect(report.summary).toEqual({ covered: 0, partiallyCovered: 0, reviewNeeded: 0, notCovered: 1 });
            expect(report.depthLimited).toBe(true);
        });

        it('reads a framework within reach as reached, with no depth cut', async () => {
            const report = await compareFrameworks(ctxFor(TA), 'MDR-F0', 'MDR-F3');

            expect(report.entries.map((e) => [e.code, e.status, e.bestSource?.isDirect])).toEqual([
                ['R-1', 'COVERED', false],
            ]);
            expect(report.depthLimited).toBe(false);
            // A's control on F3, and no other tenant's.
            expect(report.entries[0].controls.map((c) => c.code)).toEqual(['A-F3']);
            const c = await compareFrameworks(ctxFor(TC), 'MDR-F0', 'MDR-F3');
            expect(c.entries[0].controls).toEqual([]);
        });

        it('reaches the same from the browsable twin as from the row its mappings hang off', async () => {
            const fromTwin = await compareFrameworks(ctxFor(TA), SEED_TWIN, 'MDR-F3');
            const fromLibrary = await compareFrameworks(ctxFor(TA), 'MDR-F1', 'MDR-F3');
            expect(fromTwin.entries.map((e) => [e.code, e.status])).toEqual([['R-1', 'COVERED']]);
            expect(fromTwin.entries[0].bestSource).toEqual({ code: 'R-1', strength: 'EQUAL', isDirect: false, depth: 2 });
            expect(fromTwin.entries).toEqual(fromLibrary.entries);
            expect(fromTwin.framework.key).toBe(SEED_TWIN);
        });

        it('compares into and out of the NIS2 articles, holding each to its part of a shared library row', async () => {
            const into = await compareFrameworks(ctxFor(TB), N_IN, NIS2);
            const byCode = Object.fromEntries(into.entries.map((e) => [e.code, e]));
            expect(Object.fromEntries(into.entries.map((e) => [e.code, e.status]))).toEqual({
                'Art.21(2)(a)': 'PARTIALLY_COVERED',
                // Equal to the whole of NIS2-RE, so broader than each article.
                'Art.23(1)': 'COVERED',
                'Art.23(2)': 'COVERED',
                'Art.25': 'NOT_COVERED',
            });
            expect(byCode['Art.23(1)'].bestSource?.strength).toBe('SUPERSET');
            // A control on the 72-hour notification is not one on the early warning.
            expect(byCode['Art.23(2)'].controls.map((c) => c.code)).toEqual(['B-NIS2-72H']);
            expect(byCode['Art.23(1)'].controls).toEqual([]);

            const outOf = await compareFrameworks(ctxFor(TA), NIS2, N_OUT);
            expect(outOf.entries.map((e) => [e.code, e.status, e.bestSource?.code])).toEqual([
                ['OUT-REPORT', 'REVIEW_NEEDED', 'Art.23(1)'],
                ['OUT-RISK', 'PARTIALLY_COVERED', 'Art.21(2)(a)'],
            ]);
        });

        it('makes the same number of mapping reads for 10 requirements as for 100', async () => {
            const batch = jest.spyOn(RequirementMappingRepository, 'findBySourceRequirements');
            const perNode = jest.spyOn(RequirementMappingRepository, 'findBySourceRequirement');
            try {
                const narrow = await compareFrameworks(ctxFor(TA), NARROW, WIDE[2]);
                const readsAt10 = batch.mock.calls.length;
                batch.mockClear();
                const wide = await compareFrameworks(ctxFor(TA), WIDE[0], WIDE[2]);
                expect(narrow.summary.covered).toBe(10);
                expect(wide.summary.covered).toBe(100);
                expect(batch.mock.calls.length).toBe(readsAt10);
                expect(readsAt10).toBeLessThanOrEqual(MAPPING_WALK_MAX_DEPTH + 1);
                expect(perNode).not.toHaveBeenCalled();
            } finally {
                batch.mockRestore();
                perNode.mockRestore();
            }
        });

        it('serves the walk the edges the per-requirement loader does', async () => {
            const queries = [reqId['MDR-F0'], `${N_IN}|IN-1`, `${WIDE[0]}|W-007`].map((sourceRequirementId) => ({
                sourceRequirementId,
            }));
            const [preloaded, perNode] = await runInGlobalContext(async (db) => {
                const { loadEdges, truncated } = await preloadMappingEdges(db, queries.map((q) => q.sourceRequirementId));
                expect(truncated).toBe(false);
                return [
                    await resolveMappingBatch(queries, loadEdges),
                    await resolveMappingBatch(queries, createDbEdgeLoader(db)),
                ];
            });
            expect(preloaded).toEqual(perNode);
        });

        it('says so when the mapping read was cut at its bound', async () => {
            // A read that answers one row past what it was asked room for.
            const real = RequirementMappingRepository.findBySourceRequirements.bind(RequirementMappingRepository);
            const cut = jest.spyOn(RequirementMappingRepository, 'findBySourceRequirements').mockImplementation(
                async (db, query) => {
                    const rows = await real(db, query);
                    return rows.length === 0 ? rows : Array.from({ length: query.take }, () => rows[0]);
                },
            );
            try {
                const compared = await compareFrameworks(ctxFor(TA), 'MDR-F0', 'MDR-F3');
                expect([compared.truncated, compared.truncatedBy]).toEqual([true, ['MAPPING_EDGES']]);
                const traced = await traceRequirement(ctxFor(TA), 'MDR-F0', 'R-1');
                expect([traced.truncated, traced.truncatedBy]).toEqual([true, ['MAPPING_EDGES']]);
            } finally {
                cut.mockRestore();
            }
            const whole = await compareFrameworks(ctxFor(TA), 'MDR-F0', 'MDR-F3');
            expect([whole.truncated, whole.truncatedBy]).toEqual([false, []]);
        });

        it('refuses a framework compared with its own other representation', async () => {
            await expect(compareFrameworks(ctxFor(TA), 'MDR-F1', SEED_TWIN)).rejects.toMatchObject({ status: 400 });
            await expect(compareFrameworks(ctxFor(TA), 'MDR-F1', 'MDR-F1')).rejects.toMatchObject({ status: 400 });
        });

        it('answers an unknown framework 404', async () => {
            await expect(compareFrameworks(ctxFor(TA), 'MDR-F0', 'MDR-NOPE')).rejects.toMatchObject({ status: 404 });
        });
    });
});
