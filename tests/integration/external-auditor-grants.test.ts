/**
 * #6042 (auditor step 13) — External auditor grants against a real database:
 *
 *   - the CHECKs: exactly one holder; download implies view; download only on
 *     EVIDENCE; template expiry 1..365;
 *   - the composite FKs refuse another tenant's membership, invite or cycle;
 *   - a deleted cycle takes its grant row with it, and the grant then reads
 *     nothing (it only narrows);
 *   - RLS: under `app_user` a tenant sees and writes only its own grants;
 *   - the resolver over stored rows, and every where-builder over a seeded
 *     tenant (a cycle on framework F; controls in and out of F, one of them
 *     NOT_APPLICABLE; every linked area; findings attached each way; frozen
 *     and draft packs), returning exactly the in-scope rows and never tenant
 *     B's.
 */
import { MembershipStatus, PrismaClient, Role } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';
import { withTenantDb } from '@/lib/db-context';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';
import { hashInviteToken } from '@/lib/auth/invite-token';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveExternalAuditAuthority } from '@/lib/external-audit/authority';
import {
    externalAuditAssetWhere,
    externalAuditAuditWhere,
    externalAuditControlWhere,
    externalAuditEvidenceWhere,
    externalAuditFindingWhere,
    externalAuditPackWhere,
    externalAuditPolicyWhere,
    externalAuditRiskWhere,
    externalAuditTestPlanWhere,
    externalAuditTestRunWhere,
    externalAuditVendorWhere,
} from '@/app-layer/policies/external-audit-scope';
import { DB_AVAILABLE, DB_URL } from './db-helper';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';

const db = new PrismaClient({
    adapter: new PrismaPg({ connectionString: DB_URL }),
    transactionOptions: TENANT_TX_OPTIONS,
});

const describeFn = DB_AVAILABLE ? describe : describe.skip;

const TAG = `xag-${randomUUID().slice(0, 8)}`;
const A = `t-${TAG}-a`;
const B = `t-${TAG}-b`;
const FW_IN = `fw-${TAG}-in`;
const FW_OUT = `fw-${TAG}-out`;
const LATER = new Date(Date.now() + 90 * 24 * 3600 * 1000);

const ids: Record<string, string> = {};

async function seedTenant(t: string, suffix: string) {
    await db.tenant.create({ data: { id: t, name: t, slug: `${TAG}-${suffix}` } });
    const email = `${TAG}-${suffix}@example.test`;
    const user = await db.user.create({ data: { email, emailHash: hashForLookup(email) } });
    ids[`user-${suffix}`] = user.id;
    const owner = await db.tenantMembership.create({
        data: { tenantId: t, userId: user.id, role: Role.ADMIN, status: MembershipStatus.ACTIVE },
    });
    ids[`owner-${suffix}`] = owner.id;
    const auditorEmail = `${TAG}-${suffix}-aud@example.test`;
    const auditor = await db.user.create({ data: { email: auditorEmail, emailHash: hashForLookup(auditorEmail) } });
    ids[`auditorUser-${suffix}`] = auditor.id;
    const m = await db.tenantMembership.create({
        data: { tenantId: t, userId: auditor.id, role: Role.EXTERNAL_AUDITOR, status: MembershipStatus.ACTIVE },
    });
    ids[`auditor-${suffix}`] = m.id;
    const invite = await db.tenantInvite.create({
        data: {
            tenantId: t,
            email: `${TAG}-${suffix}-inv@example.test`,
            role: Role.EXTERNAL_AUDITOR,
            tokenHash: hashInviteToken(`${TAG}-${suffix}-token`),
            invitedById: user.id,
            expiresAt: LATER,
        },
    });
    ids[`invite-${suffix}`] = invite.id;

    // One control in F (applicable), one in F (NOT applicable), one outside F.
    const cycle = await db.auditCycle.create({
        data: { tenantId: t, frameworkKey: FW_IN, frameworkVersion: '1', name: 'Cycle', createdByUserId: user.id },
    });
    ids[`cycle-${suffix}`] = cycle.id;
    const otherCycle = await db.auditCycle.create({
        data: { tenantId: t, frameworkKey: FW_OUT, frameworkVersion: '1', name: 'Other', createdByUserId: user.id },
    });
    ids[`otherCycle-${suffix}`] = otherCycle.id;

    const mk = async (name: string, reqKey: string, applicability: 'APPLICABLE' | 'NOT_APPLICABLE') => {
        const c = await db.control.create({ data: { tenantId: t, name: `${name}-${suffix}`, applicability } });
        await db.controlRequirementLink.create({
            data: { tenantId: t, controlId: c.id, requirementId: ids[reqKey] },
        });
        return c.id;
    };
    const cIn = await mk('in', 'req-in', 'APPLICABLE');
    const cNa = await mk('na', 'req-in', 'NOT_APPLICABLE');
    const cOut = await mk('out', 'req-out', 'APPLICABLE');
    Object.assign(ids, { [`cIn-${suffix}`]: cIn, [`cNa-${suffix}`]: cNa, [`cOut-${suffix}`]: cOut });

    for (const [k, c] of [
        ['in', cIn],
        ['out', cOut],
    ] as const) {
        const ev = await db.evidence.create({ data: { tenantId: t, type: 'TEXT', title: `ev-${k}` } });
        await db.evidenceControlLink.create({ data: { tenantId: t, evidenceId: ev.id, controlId: c } });
        const pol = await db.policy.create({ data: { tenantId: t, slug: `pol-${k}-${TAG}`, title: `pol-${k}` } });
        await db.policyControlLink.create({ data: { tenantId: t, policyId: pol.id, controlId: c } });
        const risk = await db.risk.create({ data: { tenantId: t, title: `risk-${k}` } });
        await db.riskControl.create({ data: { tenantId: t, riskId: risk.id, controlId: c } });
        const asset = await db.asset.create({ data: { tenantId: t, name: `asset-${k}`, type: 'SYSTEM' } });
        await db.controlAsset.create({ data: { tenantId: t, assetId: asset.id, controlId: c } });
        const plan = await db.controlTestPlan.create({
            data: { tenantId: t, controlId: c, name: `plan-${k}`, createdByUserId: user.id },
        });
        await db.controlTestRun.create({
            data: { tenantId: t, controlId: c, testPlanId: plan.id, createdByUserId: user.id },
        });
        const vendor = await db.vendor.create({ data: { tenantId: t, name: `vendor-${k}` } });
        await db.vendorLink.create({ data: { tenantId: t, vendorId: vendor.id, entityType: 'CONTROL', entityId: c } });
        await db.finding.create({
            data: { tenantId: t, severity: 'LOW', type: 'OBSERVATION', title: `fnd-control-${k}`, description: 'd', controlId: c },
        });
    }
    // Findings attached to the cycle, and to one of its audits; one to the other cycle.
    const audit = await db.audit.create({ data: { tenantId: t, title: 'audit-in', auditCycleId: cycle.id } });
    await db.audit.create({ data: { tenantId: t, title: 'audit-out', auditCycleId: otherCycle.id } });
    await db.finding.create({
        data: { tenantId: t, severity: 'LOW', type: 'OBSERVATION', title: 'fnd-cycle', description: 'd', auditCycleId: cycle.id },
    });
    await db.finding.create({
        data: { tenantId: t, severity: 'LOW', type: 'OBSERVATION', title: 'fnd-audit', description: 'd', auditId: audit.id },
    });
    await db.finding.create({
        data: {
            tenantId: t,
            severity: 'LOW',
            type: 'OBSERVATION',
            title: 'fnd-other-cycle',
            description: 'd',
            auditCycleId: otherCycle.id,
        },
    });
    await db.auditPack.create({ data: { tenantId: t, auditCycleId: cycle.id, name: 'pack-frozen', status: 'FROZEN' } });
    await db.auditPack.create({ data: { tenantId: t, auditCycleId: cycle.id, name: 'pack-draft', status: 'DRAFT' } });
    await db.auditPack.create({
        data: { tenantId: t, auditCycleId: otherCycle.id, name: 'pack-other', status: 'EXPORTED' },
    });
}

async function teardown() {
    const tenantId = { in: [A, B] };
    const w = { where: { tenantId } };
    await db.externalAuditorGrantTemplate.deleteMany(w);
    await db.externalAuditorGrant.deleteMany(w);
    await db.vendorLink.deleteMany(w);
    await db.vendor.deleteMany(w);
    await db.finding.deleteMany(w);
    await db.auditPack.deleteMany(w);
    await db.audit.deleteMany(w);
    await db.controlTestRun.deleteMany(w);
    await db.controlTestPlan.deleteMany(w);
    await db.controlAsset.deleteMany(w);
    await db.asset.deleteMany(w);
    await db.riskControl.deleteMany(w);
    await db.risk.deleteMany(w);
    await db.policyControlLink.deleteMany(w);
    await db.policy.deleteMany(w);
    await db.evidenceControlLink.deleteMany(w);
    await db.evidence.deleteMany(w);
    await db.controlRequirementLink.deleteMany(w);
    await db.control.deleteMany(w);
    await db.auditCycle.deleteMany(w);
    await db.tenantInvite.deleteMany(w);
    await db.tenantMembership.deleteMany(w);
    await deleteAuditRowsForTenants(db, [A, B]);
    await db.user.deleteMany({ where: { email: { startsWith: TAG } } });
    await db.tenant.deleteMany({ where: { id: tenantId } });
    await db.frameworkRequirement.deleteMany({ where: { frameworkId: { in: [ids.fwIn, ids.fwOut].filter(Boolean) } } });
    await db.framework.deleteMany({ where: { key: { in: [FW_IN, FW_OUT] } } });
}

async function grant(
    t: string,
    suffix: string,
    opts: {
        scopeMode: 'WORKSPACE' | 'CYCLES';
        cycles?: string[];
        expiresAt?: Date;
        areas?: Array<{ area: string; canView?: boolean; canDownload?: boolean }>;
    },
) {
    const g = await db.externalAuditorGrant.create({
        data: {
            tenantId: t,
            membershipId: ids[`auditor-${suffix}`],
            scopeMode: opts.scopeMode,
            expiresAt: opts.expiresAt ?? LATER,
            createdByUserId: ids[`user-${suffix}`],
            areas: {
                create: (opts.areas ?? [{ area: 'CONTROLS' }]).map((a) => ({
                    area: a.area as never,
                    canView: a.canView ?? true,
                    canDownload: a.canDownload ?? false,
                })),
            },
            cycles: { create: (opts.cycles ?? []).map((auditCycleId) => ({ auditCycleId })) },
        },
    });
    return g.id;
}

describeFn('External auditor grants (real DB)', () => {
    beforeAll(async () => {
        const fwIn = await db.framework.create({ data: { key: FW_IN, name: 'In' } });
        const fwOut = await db.framework.create({ data: { key: FW_OUT, name: 'Out' } });
        Object.assign(ids, { fwIn: fwIn.id, fwOut: fwOut.id });
        ids['req-in'] = (await db.frameworkRequirement.create({ data: { frameworkId: fwIn.id, code: 'I.1', title: 'In' } })).id;
        ids['req-out'] = (await db.frameworkRequirement.create({ data: { frameworkId: fwOut.id, code: 'O.1', title: 'Out' } })).id;
        await seedTenant(A, 'a');
        await seedTenant(B, 'b');
    }, 120_000);

    afterAll(async () => {
        await teardown();
        await db.$disconnect();
    }, 120_000);

    afterEach(async () => {
        await db.externalAuditorGrant.deleteMany({ where: { tenantId: { in: [A, B] } } });
    });

    describe('CHECKs', () => {
        it('a grant names exactly one of a membership and an invite', async () => {
            const base = { tenantId: A, scopeMode: 'WORKSPACE' as const, expiresAt: LATER, createdByUserId: ids['user-a'] };
            await expect(db.externalAuditorGrant.create({ data: base })).rejects.toThrow(/exactly_one_holder/);
            await expect(
                db.externalAuditorGrant.create({
                    data: { ...base, membershipId: ids['auditor-a'], inviteId: ids['invite-a'] },
                }),
            ).rejects.toThrow(/exactly_one_holder/);
            await expect(db.externalAuditorGrant.create({ data: { ...base, inviteId: ids['invite-a'] } })).resolves.toBeTruthy();
        });

        it('download implies view, and exists only on EVIDENCE', async () => {
            await expect(
                grant(A, 'a', { scopeMode: 'WORKSPACE', areas: [{ area: 'EVIDENCE', canView: false, canDownload: true }] }),
            ).rejects.toThrow(/download_implies_view/);
            await expect(
                grant(A, 'a', { scopeMode: 'WORKSPACE', areas: [{ area: 'RISKS', canDownload: true }] }),
            ).rejects.toThrow(/download_evidence_only/);
            await expect(
                grant(A, 'a', { scopeMode: 'WORKSPACE', areas: [{ area: 'EVIDENCE', canDownload: true }] }),
            ).resolves.toBeTruthy();
        });

        it('a template expiry is 1..365 days', async () => {
            for (const expiryDays of [0, 366]) {
                await expect(db.externalAuditorGrantTemplate.create({ data: { tenantId: A, expiryDays } })).rejects.toThrow(
                    /expiry_days_range/,
                );
            }
            await db.externalAuditorGrantTemplate.create({ data: { tenantId: A, expiryDays: 30 } });
            await db.externalAuditorGrantTemplate.deleteMany({ where: { tenantId: A } });
        });
    });

    describe('composite FKs', () => {
        it("refuse another tenant's membership, invite and cycle", async () => {
            const base = { tenantId: A, scopeMode: 'CYCLES' as const, expiresAt: LATER, createdByUserId: ids['user-a'] };
            await expect(
                db.externalAuditorGrant.create({ data: { ...base, membershipId: ids['auditor-b'] } }),
            ).rejects.toThrow();
            await expect(db.externalAuditorGrant.create({ data: { ...base, inviteId: ids['invite-b'] } })).rejects.toThrow();
            await expect(grant(A, 'a', { scopeMode: 'CYCLES', cycles: [ids['cycle-b']] })).rejects.toThrow();
        });
    });

    describe('a deleted cycle only narrows', () => {
        it('a hard-deleted cycle takes its grant row, and the grant reads nothing', async () => {
            const user = ids['user-a'];
            const doomed = await db.auditCycle.create({
                data: { tenantId: A, frameworkKey: FW_IN, frameworkVersion: '1', name: 'Doomed', createdByUserId: user },
            });
            const gid = await grant(A, 'a', { scopeMode: 'CYCLES', cycles: [doomed.id] });
            const now = new Date();
            const before = await resolveExternalAuditAuthority(db, { tenantId: A, membershipId: ids['auditor-a'], now });
            expect(before.scope).toEqual({ mode: 'CYCLES', cycleIds: [doomed.id], frameworkIds: [ids.fwIn] });

            await db.auditCycle.delete({ where: { id: doomed.id } });
            expect(await db.externalAuditorGrantCycle.count({ where: { grantId: gid } })).toBe(0);
            const after = await resolveExternalAuditAuthority(db, { tenantId: A, membershipId: ids['auditor-a'], now });
            expect(after.scope).toEqual({ mode: 'CYCLES', cycleIds: [], frameworkIds: [] });
            expect(await db.control.count({ where: externalAuditControlWhere({ tenantId: A, externalAudit: after }) })).toBe(0);
        });

        it('a soft-deleted cycle drops out of the scope', async () => {
            await grant(A, 'a', { scopeMode: 'CYCLES', cycles: [ids['cycle-a']] });
            await db.auditCycle.update({ where: { id: ids['cycle-a'] }, data: { deletedAt: new Date() } });
            try {
                const a = await resolveExternalAuditAuthority(db, {
                    tenantId: A,
                    membershipId: ids['auditor-a'],
                    now: new Date(),
                });
                expect(a.scope).toEqual({ mode: 'CYCLES', cycleIds: [], frameworkIds: [] });
            } finally {
                await db.auditCycle.update({ where: { id: ids['cycle-a'] }, data: { deletedAt: null } });
            }
        });
    });

    describe('RLS', () => {
        it('under app_user a tenant reads only its own grants and cannot write another tenant’s', async () => {
            await grant(A, 'a', { scopeMode: 'WORKSPACE' });
            await grant(B, 'b', { scopeMode: 'WORKSPACE' });
            const seen = await withTenantDb(A, (tx) =>
                Promise.all([
                    tx.externalAuditorGrant.findMany({ select: { tenantId: true } }),
                    tx.externalAuditorGrantArea.findMany({ select: { tenantId: true } }),
                ]),
            );
            expect(seen[0].map((r) => r.tenantId)).toEqual([A]);
            expect(new Set(seen[1].map((r) => r.tenantId))).toEqual(new Set([A]));
            await expect(
                withTenantDb(A, (tx) =>
                    tx.externalAuditorGrantTemplate.create({ data: { tenantId: B, expiryDays: 30 } }),
                ),
            ).rejects.toThrow();
        });
    });

    describe('resolver and scope over stored rows', () => {
        async function authorityFor(opts: Parameters<typeof grant>[2]) {
            await grant(A, 'a', opts);
            return resolveExternalAuditAuthority(db, { tenantId: A, membershipId: ids['auditor-a'], now: new Date() });
        }

        it('an expired grant resolves to nothing', async () => {
            const a = await authorityFor({ scopeMode: 'WORKSPACE', expiresAt: new Date(Date.now() - 1000) });
            expect(a.grantId).toBeNull();
            expect(await db.control.count({ where: externalAuditControlWhere({ tenantId: A, externalAudit: a }) })).toBe(0);
        });

        it('CYCLES reads exactly what the cycle reaches, and nothing of tenant B', async () => {
            const externalAudit = await authorityFor({ scopeMode: 'CYCLES', cycles: [ids['cycle-a']] });
            const ctx = { tenantId: A, externalAudit };
            const names = async <T extends { [k: string]: unknown }>(rows: Promise<T[]>, key: string) =>
                (await rows).map((r) => r[key] as string).sort();

            expect(await names(db.control.findMany({ where: externalAuditControlWhere(ctx) }), 'name')).toEqual([
                'in-a',
                'na-a',
            ]);
            expect(await names(db.evidence.findMany({ where: externalAuditEvidenceWhere(ctx) }), 'title')).toEqual(['ev-in']);
            expect(await names(db.policy.findMany({ where: externalAuditPolicyWhere(ctx) }), 'title')).toEqual(['pol-in']);
            expect(await names(db.risk.findMany({ where: externalAuditRiskWhere(ctx) }), 'title')).toEqual(['risk-in']);
            expect(await names(db.asset.findMany({ where: externalAuditAssetWhere(ctx) }), 'name')).toEqual(['asset-in']);
            expect(await names(db.controlTestPlan.findMany({ where: externalAuditTestPlanWhere(ctx) }), 'name')).toEqual([
                'plan-in',
            ]);
            const runs = await db.controlTestRun.findMany({ where: externalAuditTestRunWhere(ctx), select: { controlId: true } });
            expect(runs.map((r) => r.controlId)).toEqual([ids['cIn-a']]);
            const vendorWhere = await externalAuditVendorWhere(db, ctx);
            expect(await names(db.vendor.findMany({ where: vendorWhere }), 'name')).toEqual(['vendor-in']);
            expect(await names(db.finding.findMany({ where: externalAuditFindingWhere(ctx) }), 'title')).toEqual([
                'fnd-audit',
                'fnd-control-in',
                'fnd-cycle',
            ]);
            expect(await names(db.audit.findMany({ where: externalAuditAuditWhere(ctx) }), 'title')).toEqual(['audit-in']);
            expect(await names(db.auditPack.findMany({ where: externalAuditPackWhere(ctx) }), 'name')).toEqual([
                'pack-frozen',
            ]);
        });

        it('WORKSPACE reads the tenant’s live rows, frozen packs only, and nothing of tenant B', async () => {
            const externalAudit = await authorityFor({ scopeMode: 'WORKSPACE' });
            const ctx = { tenantId: A, externalAudit };
            expect(await db.control.count({ where: externalAuditControlWhere(ctx) })).toBe(3);
            expect(await db.finding.count({ where: externalAuditFindingWhere(ctx) })).toBe(5);
            const packs = await db.auditPack.findMany({ where: externalAuditPackWhere(ctx), select: { name: true } });
            expect(packs.map((p) => p.name).sort()).toEqual(['pack-frozen', 'pack-other']);
            const vendors = await db.vendor.findMany({ where: await externalAuditVendorWhere(db, ctx), select: { tenantId: true } });
            expect(new Set(vendors.map((v) => v.tenantId))).toEqual(new Set([A]));
        });
    });
});
