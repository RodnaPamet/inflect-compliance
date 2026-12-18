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
 * Tenants, each isolating one claim:
 *   A  a control on F3's requirement: the trace names it, the comparison
 *      names it.
 *   B  a control on F1's SEEDED row only: the trace of F0 lands on F1's
 *      library row and still names B's control (the family collapse).
 *   C  nothing: no tenant's control leaks in.
 */
import { MembershipStatus, PrismaClient, Role } from '@prisma/client';

import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient, resetDatabase } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { compareFrameworks, traceRequirement } from '@/app-layer/usecases/framework';
import { DEFAULT_MAX_DEPTH } from '@/app-layer/services/mapping-resolution';
import { MAPPING_WALK_MAX_DEPTH } from '@/lib/mapping-report-bounds';

const prisma: PrismaClient = prismaTestClient();
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(60_000);

const KEYS = ['MDR-F0', 'MDR-F1', 'MDR-F2', 'MDR-F3', 'MDR-F4'];
const SEED_TWIN = 'MDR-F1S';
const F1_URN = 'urn:inflect:test:mdr-f1';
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
    const fws = await prisma.framework.findMany({ where: { key: { in: [...KEYS, SEED_TWIN] } }, select: { id: true } });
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

        it('refuses a framework compared with its own other representation', async () => {
            await expect(compareFrameworks(ctxFor(TA), 'MDR-F1', SEED_TWIN)).rejects.toMatchObject({ status: 400 });
            await expect(compareFrameworks(ctxFor(TA), 'MDR-F1', 'MDR-F1')).rejects.toMatchObject({ status: 400 });
        });

        it('answers an unknown framework 404', async () => {
            await expect(compareFrameworks(ctxFor(TA), 'MDR-F0', 'MDR-NOPE')).rejects.toMatchObject({ status: 404 });
        });
    });
});
