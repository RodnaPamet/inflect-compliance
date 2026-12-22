/**
 * #6036 Step 7b — reviewed findings carried into the next cycle, against a
 * real database.
 *
 * Owner decisions 2026-11-30: a reviewed finding stays in its cycle as
 * Reviewed, and is copied into the next cycle of the same framework as Open
 * when that cycle is created. Draft and Prepared findings stay behind, and the
 * new cycle says how many.
 */
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { runInTenantContext } from '@/lib/db-context';
import { carryReviewedFindingsForwardInTx } from '@/app-layer/usecases/audit-readiness/carry-forward';
import { getAuditCycle } from '@/app-layer/usecases/audit-readiness/cycles';
import { getFinding } from '@/app-layer/usecases/finding';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
const T = 'finding-carry-forward-t1';
const ADMIN_EMAIL = 'admin@finding-carry-forward.test';

let ctx: RequestContext;

async function clear() {
    await prisma.findingRisk.deleteMany({ where: { tenantId: T } });
    await prisma.finding.deleteMany({ where: { tenantId: T } });
    await prisma.risk.deleteMany({ where: { tenantId: T } });
    await prisma.audit.deleteMany({ where: { tenantId: T } });
    await prisma.auditCycle.deleteMany({ where: { tenantId: T } });
    await prisma.tenantMembership.deleteMany({ where: { tenantId: T } });
    await deleteAuditRowsForTenants(prisma, [T]);
    await prisma.tenant.deleteMany({ where: { id: T } });
    // The e-mail column is encrypted, so the person is found by its lookup hash.
    await prisma.user.deleteMany({ where: { emailHash: hashForLookup(ADMIN_EMAIL) } });
}

beforeAll(async () => {
    await clear();
    await prisma.tenant.create({ data: { id: T, name: T, slug: T } });
    const user = await prisma.user.create({ data: { email: ADMIN_EMAIL, emailHash: hashForLookup(ADMIN_EMAIL) } });
    await prisma.tenantMembership.create({ data: { tenantId: T, userId: user.id, role: Role.ADMIN } });
    ctx = makeRequestContext('ADMIN', { tenantId: T, tenantSlug: T, userId: user.id });
});

afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

async function cycle(name: string, frameworkKey: string, createdAt: Date) {
    return prisma.auditCycle.create({
        data: { tenantId: T, name, frameworkKey, frameworkVersion: '2022', createdByUserId: ctx.userId, createdAt },
    });
}

async function finding(over: Record<string, unknown>) {
    return runInTenantContext(ctx, (db) =>
        db.finding.create({
            data: {
                tenantId: T,
                title: 'A finding',
                description: 'What was found',
                severity: 'HIGH',
                type: 'NONCONFORMITY',
                status: 'IN_PROGRESS',
                ...over,
            } as never,
        }),
    );
}

const carry = (to: { id: string; name: string; frameworkKey: string; createdAt: Date }) =>
    runInTenantContext(ctx, (db) => carryReviewedFindingsForwardInTx(db, ctx, to));

describe('carrying reviewed findings into the next cycle', () => {
    it('copies only the previous cycle’s Reviewed findings, once, and leaves the rest behind', async () => {
        const q1 = await cycle('ISO Q1', 'ISO27001', new Date('2026-01-01T00:00:00Z'));
        const audit = await prisma.audit.create({ data: { tenantId: T, title: 'Q1 fieldwork', auditCycleId: q1.id } });
        const risk = await prisma.risk.create({ data: { tenantId: T, title: 'Leaver access', createdByUserId: ctx.userId } as never });

        const reviewedInAudit = await finding({
            auditId: audit.id,
            title: 'Leavers keep access',
            description: 'Two leavers kept VPN access.',
            reviewState: 'REVIEWED',
            assigneeUserId: ctx.userId,
            dueDate: new Date('2026-03-01T00:00:00Z'),
        });
        await prisma.findingRisk.create({ data: { tenantId: T, findingId: reviewedInAudit.id, riskId: risk.id } });
        const reviewedOnCycle = await finding({ auditCycleId: q1.id, title: 'Carried before', reviewState: 'REVIEWED' });
        await finding({ auditId: audit.id, title: 'Still a draft', reviewState: 'DRAFT' });
        await finding({ auditId: audit.id, title: 'Prepared, not reviewed', reviewState: 'PREPARED' });
        await finding({ auditId: audit.id, title: 'Reviewed but deleted', reviewState: 'REVIEWED', deletedAt: new Date() });

        const q2 = await cycle('ISO Q2', 'ISO27001', new Date('2026-04-01T00:00:00Z'));
        const result = await carry(q2);
        expect(result).toEqual({ fromCycle: { id: q1.id, name: 'ISO Q1' }, carried: 2, truncated: false, leftUnreviewed: 2 });

        const copies = await prisma.finding.findMany({ where: { tenantId: T, auditCycleId: q2.id }, orderBy: { title: 'asc' } });
        expect(copies.map((c) => c.carriedForwardFromId).sort()).toEqual([reviewedInAudit.id, reviewedOnCycle.id].sort());
        const copy = copies.find((c) => c.carriedForwardFromId === reviewedInAudit.id)!;
        expect(copy).toMatchObject({
            title: 'Leavers keep access',
            status: 'OPEN',
            reviewState: 'DRAFT',
            auditId: null,
            // None of the client's remediation fields travel.
            assigneeUserId: null,
            dueDate: null,
            raisedByUserId: ctx.userId,
        });
        // The description is re-encrypted for the copy and reads back the same.
        expect((await getFinding(ctx, copy.id)).description).toBe('Two leavers kept VPN access.');
        expect(await prisma.findingRisk.count({ where: { tenantId: T, findingId: copy.id, riskId: risk.id } })).toBe(1);

        // The original is untouched.
        expect(await prisma.finding.findUniqueOrThrow({ where: { id: reviewedInAudit.id } })).toMatchObject({
            status: 'IN_PROGRESS',
            reviewState: 'REVIEWED',
            auditId: audit.id,
        });

        // A second carry copies nothing more, and the database holds one copy each.
        expect((await carry(q2)).carried).toBe(0);
        await expect(
            prisma.finding.create({
                data: {
                    tenantId: T,
                    title: 'dup',
                    description: '',
                    severity: 'LOW',
                    type: 'OBSERVATION',
                    carriedForwardFromId: reviewedInAudit.id,
                },
            }),
        ).rejects.toThrow();

        // The cycle page's counts.
        const q2Read = await getAuditCycle(ctx, q2.id);
        expect(q2Read.carryForward).toEqual({ previousCycle: { id: q1.id, name: 'ISO Q1' }, carried: 2, leftUnreviewed: 2 });
    }, 60_000);

    it('a cycle of another framework, or the first of its framework, inherits nothing', async () => {
        const soc = await cycle('SOC 2 2026', 'SOC2', new Date('2026-05-01T00:00:00Z'));
        expect(await carry(soc)).toEqual({ fromCycle: null, carried: 0, truncated: false, leftUnreviewed: 0 });
        expect((await getAuditCycle(ctx, soc.id)).carryForward).toEqual({ previousCycle: null, carried: 0, leftUnreviewed: 0 });
    });
});
