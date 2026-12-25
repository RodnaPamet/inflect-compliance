/**
 * P14.2a — ERP BOOKS, FISCAL PERIODS AND ACCOUNTING POLICIES (Inflect
 * Business), against the real database with row-level security live.
 *
 * What the part carries: an ERP-only workspace opens a book and its periods
 * in order, each in the currency of its month (BGN before 2026, EUR after);
 * a policy revision is frozen at draft, decided once by somebody other than
 * its drafter, and never takes effect inside a closed period; the policy in
 * force on a day is read from the approved timeline, so a historical lev
 * period keeps the policy it was kept under; the database refuses every
 * rewrite the usecases refuse; another workspace sees nothing.
 */
import { PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import {
    closeErpFiscalPeriod,
    createErpBook,
    decideErpAccountingPolicy,
    draftErpAccountingPolicy,
    getErpBook,
    listErpBooks,
    openErpFiscalPeriod,
    readPolicyInForceInTx,
} from '@/app-layer/usecases/erp/books';
import { policyContentHash } from '@/lib/erp/books';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_A = `erpb-a-${SUITE}`;
const ORG_B = `erpb-b-${SUITE}`;
const ORG_C = `erpb-c-${SUITE}`;
/** Holds ERP only (no CRM). */
const T1 = `erpb-t1-${SUITE}`;
/** Another organization's ERP workspace. */
const T2 = `erpb-t2-${SUITE}`;
/** Flagged, but its organization holds no grant: ERP is off. */
const T3 = `erpb-t3-${SUITE}`;
const TENANTS = [T1, T2, T3];
const ORGS = [ORG_A, ORG_B, ORG_C];

const saved = process.env.MODULE_PREVIEW_ERP_TENANTS;
const orgId: Record<string, string> = {};
const user: Record<'owner' | 'clerk' | 'reader' | 'auditor' | 'owner2' | 'owner3', string> = {
    owner: '', clerk: '', reader: '', auditor: '', owner2: '', owner3: '',
};

async function ctxOf(tenantId: string, userId: string): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId }, userId);
    return makeRequestContext(t.role, {
        requestId: randomUUID(),
        userId,
        tenantId: t.tenant.id,
        tenantSlug: t.tenant.slug,
        role: t.role,
        membershipRole: t.membership.role,
        permissions: t.permissions,
        appPermissions: t.appPermissions,
        heldModules: t.heldModules,
    });
}

async function reasonOf(p: Promise<unknown>): Promise<string> {
    try {
        await p;
    } catch (err) {
        const e = err as { status?: number; details?: { reason?: string } };
        return e.details?.reason ?? `status-${e.status ?? 'none'}`;
    }
    return 'resolved';
}

async function statusOf(p: Promise<unknown>): Promise<number | 'resolved'> {
    try {
        await p;
    } catch (err) {
        return (err as { status?: number }).status ?? 0;
    }
    return 'resolved';
}


beforeAll(async () => {
    process.env.MODULE_PREVIEW_ERP_TENANTS = TENANTS.join(',');
    for (const slug of ORGS) {
        orgId[slug] = (await prisma.organization.create({ data: { name: slug, slug } })).id;
    }
    await prisma.organizationModuleGrant.createMany({
        data: [
            { organizationId: orgId[ORG_A], module: 'ERP' },
            { organizationId: orgId[ORG_B], module: 'ERP' },
        ],
    });
    const orgOf: Record<string, string> = { [T1]: ORG_A, [T2]: ORG_B, [T3]: ORG_C };
    for (const t of TENANTS) {
        await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId[orgOf[t]] } });
    }
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
        const email = `erpb-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `ERP ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.clerk, role: Role.EDITOR },
            { tenantId: T1, userId: user.reader, role: Role.READER },
            { tenantId: T1, userId: user.auditor, role: Role.AUDITOR },
            { tenantId: T2, userId: user.owner2, role: Role.OWNER },
            { tenantId: T3, userId: user.owner3, role: Role.OWNER },
        ],
    });
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_ERP_TENANTS;
    else process.env.MODULE_PREVIEW_ERP_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.erpAccountingPolicy.deleteMany(inTenants);
    await prisma.erpFiscalPeriod.deleteMany(inTenants);
    await prisma.erpBook.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    const userIds = Object.values(user);
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

const SERIES = [
    { documentKind: 'INVOICE', prefix: '', nextNumber: 1 },
    { documentKind: 'CREDIT_NOTE', prefix: 'CN', nextNumber: 1 },
];

describe('ERP books, periods and policies (P14.2a)', () => {
    it('opens a book in an ERP-only workspace, periods in order and in the currency of their month', async () => {
        const clerk = await ctxOf(T1, user.clerk);
        expect(clerk.heldModules).toEqual(['ERP']);
        const book = await createErpBook(clerk, {
            code: 'main', entityLabel: 'Примерна Търговия ЕООД', taxpayerId: '123456789', vatNumber: 'BG123456789', openingPeriod: '2025-11',
        });
        expect(book.code).toBe('MAIN');
        expect(book.periods).toEqual([expect.objectContaining({ periodCode: '2025-11', startsOn: '2025-11-01', endsOn: '2025-11-30', currency: 'BGN' })]);
        expect(await reasonOf(createErpBook(clerk, { code: 'MAIN', entityLabel: 'x', taxpayerId: '123456789', openingPeriod: '2025-11' }))).toBe('ERP_BOOK_CODE_TAKEN');

        expect(await reasonOf(openErpFiscalPeriod(clerk, book.id, { periodCode: '2026-01' }))).toBe('ERP_PERIOD_OUT_OF_ORDER');
        const dec = await openErpFiscalPeriod(clerk, book.id, { periodCode: '2025-12' });
        expect(dec).toEqual(expect.objectContaining({ currency: 'BGN', endsOn: '2025-12-31', replayed: false }));
        const jan = await openErpFiscalPeriod(clerk, book.id, { periodCode: '2026-01' });
        expect(jan.currency).toBe('EUR');
        expect((await openErpFiscalPeriod(clerk, book.id, { periodCode: '2026-01' })).replayed).toBe(true);
        // Two concurrent opens of the next month leave one period.
        const both = await Promise.all([
            openErpFiscalPeriod(clerk, book.id, { periodCode: '2026-02' }),
            openErpFiscalPeriod(clerk, book.id, { periodCode: '2026-02' }),
        ]);
        expect(both[0].id).toBe(both[1].id);
        expect(both.filter((p) => p.replayed)).toHaveLength(1);

        // The database holds the currency rule and the month whatever the writer.
        await expect(prisma.erpFiscalPeriod.create({
            data: { tenantId: T1, bookId: book.id, periodCode: '2026-03', startsOn: new Date('2026-03-01'), endsOn: new Date('2026-03-31'), currency: 'BGN' },
        })).rejects.toThrow(/ErpFiscalPeriod_shape/);
        await expect(prisma.erpBook.update({ where: { id: book.id }, data: { taxpayerId: '987654321' } })).rejects.toThrow(/ERP_BOOK_FIXED/);

        const reader = await ctxOf(T1, user.reader);
        expect((await listErpBooks(reader)).map((b) => b.id)).toContain(book.id);
        expect(await reasonOf(createErpBook(reader, { code: 'R1', entityLabel: 'x', taxpayerId: '123456789', openingPeriod: '2026-01' }))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
    });

    it('decides a policy once, never by its drafter, and keeps the historical timeline', async () => {
        const clerk = await ctxOf(T1, user.clerk);
        const owner = await ctxOf(T1, user.owner);
        const book = await createErpBook(clerk, { code: 'POL', entityLabel: 'Policy Book AD', taxpayerId: '111222333', openingPeriod: '2025-12' });

        const lev = await draftErpAccountingPolicy(clerk, book.id, { effectiveFrom: '2025-12-01', vatStatus: 'NOT_REGISTERED', documentSeries: SERIES });
        expect(lev.revision).toBe(1);
        expect(lev.documentSeries.map((s) => s.documentKind)).toEqual(['CREDIT_NOTE', 'INVOICE']);
        expect(lev.contentHash).toBe(policyContentHash({
            bookId: book.id, revision: 1, effectiveFrom: '2025-12-01', vatStatus: 'NOT_REGISTERED',
            conversionRule: 'BGN_EUR_FIXED/1', documentSeries: SERIES, timeZone: 'Europe/Sofia',
        }));
        expect(lev.canDecide).toBe(false);

        // The clerk cannot approve; the drafter never decides their own.
        expect(await reasonOf(decideErpAccountingPolicy(clerk, lev.id, { decision: 'APPROVE', contentHash: lev.contentHash }))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        const ownDraft = await draftErpAccountingPolicy(owner, book.id, { effectiveFrom: '2026-02-01', vatStatus: 'REGISTERED', documentSeries: SERIES });
        expect(await reasonOf(decideErpAccountingPolicy(owner, ownDraft.id, { decision: 'APPROVE', contentHash: ownDraft.contentHash }))).toBe('ERP_POLICY_SELF_DECISION');
        await expect(prisma.erpAccountingPolicy.update({
            where: { id: ownDraft.id }, data: { status: 'APPROVED', decidedByUserId: user.owner, decidedAt: new Date() },
        })).rejects.toThrow(/ErpAccountingPolicy_shape/);
        expect(await reasonOf(decideErpAccountingPolicy(owner, lev.id, { decision: 'APPROVE', contentHash: '0'.repeat(64) }))).toBe('ERP_POLICY_HASH_MISMATCH');

        const approved = await decideErpAccountingPolicy(owner, lev.id, { decision: 'APPROVE', contentHash: lev.contentHash });
        expect(approved.status).toBe('APPROVED');
        expect((await decideErpAccountingPolicy(owner, lev.id, { decision: 'APPROVE', contentHash: lev.contentHash })).replayed).toBe(true);
        expect(await reasonOf(decideErpAccountingPolicy(owner, lev.id, { decision: 'REJECT', contentHash: lev.contentHash, rejectionCode: 'OTHER' }))).toBe('ERP_POLICY_DECIDED');
        await expect(prisma.erpAccountingPolicy.update({ where: { id: lev.id }, data: { vatStatus: 'REGISTERED' } })).rejects.toThrow(/ERP_POLICY_FIXED/);

        // A second revision on the same day is refused; a later one joins the timeline.
        const sameDay = await draftErpAccountingPolicy(clerk, book.id, { effectiveFrom: '2025-12-01', vatStatus: 'REGISTERED', documentSeries: SERIES });
        expect(await reasonOf(decideErpAccountingPolicy(owner, sameDay.id, { decision: 'APPROVE', contentHash: sameDay.contentHash }))).toBe('ERP_POLICY_EFFECTIVE_TAKEN');
        const rejected = await decideErpAccountingPolicy(owner, sameDay.id, { decision: 'REJECT', contentHash: sameDay.contentHash, rejectionCode: 'WRONG_DATE' });
        expect(rejected.rejectionCode).toBe('WRONG_DATE');

        const euro = await draftErpAccountingPolicy(clerk, book.id, { effectiveFrom: '2026-01-01', vatStatus: 'REGISTERED', documentSeries: SERIES });
        await decideErpAccountingPolicy(owner, euro.id, { decision: 'APPROVE', contentHash: euro.contentHash });

        const read = await getErpBook(clerk, book.id, '2026-01-15');
        expect(read.policyInForce).toBe(euro.id);
        expect((await getErpBook(clerk, book.id, '2025-12-20')).policyInForce).toBe(lev.id);
        expect((await getErpBook(clerk, book.id, '2025-11-30')).policyInForce).toBeNull();
        const inDec = await runInTenantContext(clerk, (db) => readPolicyInForceInTx(db, T1, book.id, '2025-12-31'));
        expect(inDec).toEqual(expect.objectContaining({ id: lev.id, vatStatus: 'NOT_REGISTERED' }));
    });

    it('closes periods in order, for good, and keeps a policy out of a closed period', async () => {
        const clerk = await ctxOf(T1, user.clerk);
        const owner = await ctxOf(T1, user.owner);
        const book = await createErpBook(clerk, { code: 'CLOSE', entityLabel: 'Close Book OOD', taxpayerId: '444555666', openingPeriod: '2026-01' });
        const feb = await openErpFiscalPeriod(clerk, book.id, { periodCode: '2026-02' });
        const jan = book.periods[0];

        expect(await reasonOf(closeErpFiscalPeriod(clerk, jan.id, { expectedVersion: 1 }))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        expect(await reasonOf(closeErpFiscalPeriod(owner, feb.id, { expectedVersion: 1 }))).toBe('ERP_PERIOD_EARLIER_OPEN');
        expect(await reasonOf(closeErpFiscalPeriod(owner, jan.id, { expectedVersion: 2 }))).toBe('ERP_STALE_VERSION');
        const closed = await closeErpFiscalPeriod(owner, jan.id, { expectedVersion: 1 });
        expect(closed).toEqual(expect.objectContaining({ status: 'CLOSED', version: 2, replayed: false }));
        expect((await closeErpFiscalPeriod(owner, jan.id, { expectedVersion: 1 })).replayed).toBe(true);
        await expect(prisma.erpFiscalPeriod.update({ where: { id: jan.id }, data: { status: 'OPEN', version: 3, closedAt: null, closedByUserId: null } }))
            .rejects.toThrow(/ERP_PERIOD_NEEDS_REOPENING/);

        const late = await draftErpAccountingPolicy(clerk, book.id, { effectiveFrom: '2026-01-20', vatStatus: 'REGISTERED', documentSeries: SERIES });
        expect(await reasonOf(decideErpAccountingPolicy(owner, late.id, { decision: 'APPROVE', contentHash: late.contentHash }))).toBe('ERP_POLICY_IN_CLOSED_PERIOD');
        // The trigger refuses the same approval from any writer.
        await expect(prisma.erpAccountingPolicy.update({
            where: { id: late.id }, data: { status: 'APPROVED', decidedByUserId: user.owner, decidedAt: new Date() },
        })).rejects.toThrow(/ERP_POLICY_IN_CLOSED_PERIOD/);
    });

    it('shows another workspace nothing and refuses a workspace without ERP', async () => {
        const clerk = await ctxOf(T1, user.clerk);
        const book = await createErpBook(clerk, { code: 'ISO', entityLabel: 'Isolated EOOD', taxpayerId: '777888999', openingPeriod: '2026-01' });
        const other = await ctxOf(T2, user.owner2);
        expect((await listErpBooks(other)).map((b) => b.id)).not.toContain(book.id);
        expect(await statusOf(getErpBook(other, book.id))).toBe(404);
        expect(await statusOf(openErpFiscalPeriod(other, book.id, { periodCode: '2026-02' }))).toBe(404);
        const off = await ctxOf(T3, user.owner3);
        expect(await statusOf(listErpBooks(off))).toBe(404);
        // app_user cannot delete a statutory record, even its own workspace's.
        await expect(runInTenantContext(clerk, (db) => db.erpBook.deleteMany({ where: { id: book.id } }))).rejects.toThrow(/permission denied/);
    });
});
