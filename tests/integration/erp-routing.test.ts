/**
 * P14.3 — ERP'S ISSUER ROUTING (Inflect Business), against the real database
 * with row-level security live.
 *
 * What the part carries: an ERP-only workspace opens a book and previews a
 * sale with no route and nothing posted; a book's issuer authority is an
 * append-only timeline that only moves forward, never inside a closed
 * period and never behind a day already routed; an approved source revision
 * binds once, to the issuer in force on its day, and a replay after the
 * cutover keeps that issuer; a revision crossing the cutover, a late entry
 * in a closed period and an unresolved external result are held for review
 * by somebody other than who bound them; the database refuses what the
 * usecases refuse; nothing is deleted; another workspace sees nothing.
 */
import { PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { prismaTestClient } from '../helpers/db';
import { lockPeriodForTest } from '../helpers/erp-close';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { withSeatsFor } from '../helpers/module-seats';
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
    openErpFiscalPeriod,
} from '@/app-layer/usecases/erp/books';
import {
    bindErpSource,
    createErpIssuerRoute,
    getErpRouting,
    listErpRoutedSources,
    previewErpSale,
    recordErpExternalResult,
    reviewErpRoutedSource,
} from '@/app-layer/usecases/erp/routing';
import { getErpCorrectionApproval, turnOnErpCorrectionApproval } from '@/app-layer/usecases/erp/correction-approval';
import { issueErpSalesInvoice } from '@/app-layer/usecases/erp/sales-documents';
import type { ErpSourceInput } from '@/app-layer/usecases/erp/routing';
import { openErpAreas } from '../helpers/erp-cutover-fixture';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_A = `erpr-a-${SUITE}`;
const ORG_B = `erpr-b-${SUITE}`;
const ORG_C = `erpr-c-${SUITE}`;
/** Holds ERP only (no CRM). */
const T1 = `erpr-t1-${SUITE}`;
/** Another organization's ERP workspace. */
const T2 = `erpr-t2-${SUITE}`;
/** Flagged, but its organization holds no grant: ERP is off. */
const T3 = `erpr-t3-${SUITE}`;
const TENANTS = [T1, T2, T3];
const ORGS = [ORG_A, ORG_B, ORG_C];

const saved = process.env.MODULE_PREVIEW_ERP_TENANTS;
const orgId: Record<string, string> = {};
const user: Record<'owner' | 'admin' | 'clerk' | 'reader' | 'owner2' | 'owner3', string> = {
    owner: '', admin: '', clerk: '', reader: '', owner2: '', owner3: '',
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




const SERIES = [{ documentKind: 'INVOICE', prefix: '', nextNumber: 1 }];
const LINES = [
    { label: 'Service', netMinor: 10000, vatRateBp: 2000 },
    { label: 'Book', netMinor: 1000, vatRateBp: 900 },
];

function source(bookId: string, over: Partial<ErpSourceInput> = {}): ErpSourceInput {
    return {
        bookId,
        eventId: `evt-${randomUUID()}`,
        sourceKind: 'NATIVE_ORDER',
        sourceRef: 'SO-1',
        sourceRevision: 1,
        contractVersion: 'erp-source/1',
        documentDay: '2026-02-27',
        currency: 'EUR',
        lines: LINES,
        ...over,
    };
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
        const email = `erpr-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `ERP ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.admin, role: Role.ADMIN },
            { tenantId: T1, userId: user.clerk, role: Role.EDITOR },
            { tenantId: T1, userId: user.reader, role: Role.READER },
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
    await prisma.erpRoutedSource.deleteMany(inTenants);
    await prisma.erpCorrectionApprovalRule.deleteMany(inTenants);
    await prisma.erpIssuerRoute.deleteMany(inTenants);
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

describe('ERP issuer routing', () => {
    let bookId = '';

    beforeEach(async () => {
        if (bookId) return;
        const clerk = await ctxOf(T1, user.clerk);
        const owner = await ctxOf(T1, user.owner);
        const book = await createErpBook(clerk, { code: 'MAIN', entityLabel: 'Synthetic Ltd', taxpayerId: '123456789', openingPeriod: '2026-01' });
        for (const p of ['2026-02', '2026-03', '2026-04']) await openErpFiscalPeriod(clerk, book.id, { periodCode: p });
        await openErpAreas(prisma, { tenantId: T1, bookId: book.id, ownerUserId: owner.userId, controllerUserId: clerk.userId });
        bookId = book.id;
    });

    test('an ERP-only workspace previews a sale with no route and posts nothing', async () => {
        const reader = await ctxOf(T1, user.reader);
        const clerk = await ctxOf(T1, user.clerk);
        const owner = await ctxOf(T1, user.owner);
        const before = await previewErpSale(reader, bookId, { documentDay: '2026-02-10', lines: LINES });
        expect(before).toMatchObject({ issuer: null, routeRevision: null, policyRevision: null, vatRegistered: false, posted: false, balanced: true, currency: 'EUR' });
        expect(before.warnings).toEqual(['VAT_CHARGED_WITHOUT_REGISTRATION', 'NO_POLICY_IN_FORCE']);

        const draft = await draftErpAccountingPolicy(clerk, bookId, { effectiveFrom: '2026-01-01', vatStatus: 'REGISTERED', documentSeries: SERIES });
        await decideErpAccountingPolicy(owner, draft.id, { decision: 'APPROVE', contentHash: draft.contentHash });
        const after = await previewErpSale(reader, bookId, { documentDay: '2026-02-10', lines: LINES });
        expect(after).toMatchObject({ issuer: null, policyRevision: 1, vatRegistered: true, warnings: [], balanced: true, posted: false });
        expect(after.priced).toMatchObject({ netMinor: 11000, vatMinor: 2090, grossMinor: 13090 });
        expect(after.journal[0]).toEqual({ account: '411', side: 'DEBIT', amountMinor: 13090 });
        // Nothing was written by a preview.
        expect(await listErpRoutedSources(reader)).toEqual([]);
        expect(await reasonOf(previewErpSale(reader, bookId, { documentDay: '2026-02-30', lines: LINES }))).toBe('ERP_FIELD_INVALID');
    });

    test('the cutover keeps each source with its first issuer, and holds what crosses it', async () => {
        const reader = await ctxOf(T1, user.reader);
        const clerk = await ctxOf(T1, user.clerk);
        const admin = await ctxOf(T1, user.admin);
        const owner = await ctxOf(T1, user.owner);

        expect(await reasonOf(bindErpSource(clerk, source(bookId)))).toBe('ERP_NO_ROUTE');
        expect(await reasonOf(createErpIssuerRoute(clerk, bookId, { issuer: 'EXTERNAL_HANDOFF', effectiveFrom: '2026-01-01' }))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        const ext = await createErpIssuerRoute(owner, bookId, { issuer: 'EXTERNAL_HANDOFF', effectiveFrom: '2026-01-01' });
        expect(ext).toMatchObject({ revision: 1, issuer: 'EXTERNAL_HANDOFF', effectiveFrom: '2026-01-01', replayed: false });
        expect((await createErpIssuerRoute(owner, bookId, { issuer: 'EXTERNAL_HANDOFF', effectiveFrom: '2026-01-01' })).replayed).toBe(true);
        expect(await reasonOf(createErpIssuerRoute(owner, bookId, { issuer: 'EXTERNAL_HANDOFF', effectiveFrom: '2026-03-01' }))).toBe('ERP_ROUTE_UNCHANGED');

        // Bound just before the cutoff.
        const evt = `evt-${randomUUID()}`;
        const first = await bindErpSource(clerk, source(bookId, { eventId: evt }));
        expect(first).toMatchObject({ issuer: 'EXTERNAL_HANDOFF', status: 'ROUTED', routeId: ext.id, grossMinor: 13090, replayed: false });

        expect(await reasonOf(createErpIssuerRoute(owner, bookId, { issuer: 'NATIVE_ERP', effectiveFrom: '2026-02-27' }))).toBe('ERP_ROUTE_BEHIND_BOUND_SOURCES');
        const native = await createErpIssuerRoute(owner, bookId, { issuer: 'NATIVE_ERP', effectiveFrom: '2026-03-01' });
        expect(native.revision).toBe(2);
        expect(await reasonOf(createErpIssuerRoute(owner, bookId, { issuer: 'EXTERNAL_HANDOFF', effectiveFrom: '2026-02-28' }))).toBe('ERP_ROUTE_OVERLAP');
        const routing = await getErpRouting(reader, bookId, '2026-03-02');
        expect(routing.routes.map((r) => [r.revision, r.issuer])).toEqual([[1, 'EXTERNAL_HANDOFF'], [2, 'NATIVE_ERP']]);
        expect(routing.routeInForce).toBe(native.id);

        // Replayed just after the cutoff: the same event, and the same revision
        // under a new event id, both keep the original issuer.
        const replay = await bindErpSource(clerk, source(bookId, { eventId: evt }));
        expect(replay).toMatchObject({ id: first.id, issuer: 'EXTERNAL_HANDOFF', replayed: true });
        const again = await bindErpSource(clerk, source(bookId));
        expect(again).toMatchObject({ id: first.id, issuer: 'EXTERNAL_HANDOFF', replayed: true });
        expect(await reasonOf(bindErpSource(clerk, source(bookId, { eventId: evt, sourceRevision: 2, documentDay: '2026-03-02' })))).toBe('ERP_EVENT_REUSED');
        expect(await reasonOf(bindErpSource(clerk, source(bookId, { lines: [{ label: 'x', netMinor: 1, vatRateBp: 0 }] })))).toBe('ERP_SOURCE_REVISION_CHANGED');

        // A later revision that moved past the cutover is held, keeping both ids.
        const crossing = await bindErpSource(clerk, source(bookId, { sourceRevision: 2, documentDay: '2026-03-02' }));
        expect(crossing).toMatchObject({ issuer: 'NATIVE_ERP', status: 'HELD_FOR_REVIEW', holdCode: 'CROSSES_CUTOVER', routeId: native.id });
        expect(await reasonOf(bindErpSource(clerk, source(bookId, { sourceRef: 'SO-2', sourceRevision: 3, documentDay: '2026-03-03' })))).toBe('resolved');
        expect(await reasonOf(bindErpSource(clerk, source(bookId, { sourceRef: 'SO-2', sourceRevision: 2, documentDay: '2026-03-03' })))).toBe('ERP_SOURCE_REVISION_SUPERSEDED');

        // A direct ERP sale after the cutover, with CRM not held at all.
        const direct = await bindErpSource(clerk, source(bookId, { sourceRef: 'SO-9', documentDay: '2026-03-05' }));
        expect(direct).toMatchObject({ issuer: 'NATIVE_ERP', status: 'ROUTED' });
        expect(await reasonOf(recordErpExternalResult(clerk, direct.id, { outcome: 'ISSUED', externalDocumentRef: 'X-1', expectedVersion: direct.version }))).toBe('ERP_SOURCE_NOT_EXTERNAL');

        // A CRM request is received by value, through its own contract only.
        expect(await reasonOf(bindErpSource(clerk, source(bookId, { sourceKind: 'CRM_INVOICE_REQUEST', sourceRef: 'Q-1' })))).toBe('ERP_CONTRACT_UNSUPPORTED');
        const crm = await bindErpSource(clerk, source(bookId, { sourceKind: 'CRM_INVOICE_REQUEST', sourceRef: 'Q-1', contractVersion: 'crm-invoice-request/1', documentDay: '2026-03-06' }));
        expect(crm).toMatchObject({ issuer: 'NATIVE_ERP', contractVersion: 'crm-invoice-request/1' });

        // External results: an issued one confirms, an unresolved one is held.
        expect(await reasonOf(recordErpExternalResult(clerk, first.id, { outcome: 'ISSUED', expectedVersion: first.version }))).toBe('ERP_FIELD_INVALID');
        const issued = await recordErpExternalResult(clerk, first.id, { outcome: 'ISSUED', externalDocumentRef: 'INV-0000000123', expectedVersion: first.version });
        expect(issued).toMatchObject({ status: 'EXTERNAL_CONFIRMED', externalDocumentRef: 'INV-0000000123', version: first.version + 1 });
        expect((await recordErpExternalResult(clerk, first.id, { outcome: 'ISSUED', externalDocumentRef: 'INV-0000000123', expectedVersion: first.version })).replayed).toBe(true);
        const pending = await bindErpSource(admin, source(bookId, { sourceRef: 'SO-4', documentDay: '2026-02-10' }));
        expect(await reasonOf(recordErpExternalResult(admin, pending.id, { outcome: 'UNRESOLVED', expectedVersion: pending.version + 5 }))).toBe('ERP_STALE_VERSION');
        const unresolved = await recordErpExternalResult(admin, pending.id, { outcome: 'UNRESOLVED', expectedVersion: pending.version });
        expect(unresolved).toMatchObject({ status: 'HELD_FOR_REVIEW', holdCode: 'EXTERNAL_RESULT_UNRESOLVED' });
        expect(await reasonOf(reviewErpRoutedSource(admin, pending.id, { decision: 'VOIDED', expectedVersion: unresolved.version }))).toBe('ERP_ROUTING_SELF_REVIEW');
        expect(await reasonOf(reviewErpRoutedSource(clerk, pending.id, { decision: 'VOIDED', expectedVersion: unresolved.version }))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        const voided = await reviewErpRoutedSource(owner, pending.id, { decision: 'VOIDED', expectedVersion: unresolved.version });
        expect(voided).toMatchObject({ status: 'REVIEWED', reviewCode: 'VOIDED', reviewedByUserId: user.owner, holdCode: 'EXTERNAL_RESULT_UNRESOLVED' });
        expect((await reviewErpRoutedSource(owner, pending.id, { decision: 'VOIDED', expectedVersion: unresolved.version })).replayed).toBe(true);
        const confirmed = await reviewErpRoutedSource(owner, crossing.id, { decision: 'CONFIRMED', expectedVersion: crossing.version });
        expect(confirmed).toMatchObject({ status: 'REVIEWED', issuer: 'NATIVE_ERP', holdCode: 'CROSSES_CUTOVER' });
        expect(await reasonOf(reviewErpRoutedSource(owner, direct.id, { decision: 'CONFIRMED', expectedVersion: direct.version }))).toBe('ERP_SOURCE_STATE');

        // Bad inputs.
        expect(await reasonOf(bindErpSource(clerk, source(bookId, { sourceRef: 'SO-5', documentDay: '2025-12-31' })))).toBe('ERP_SOURCE_CURRENCY');
        expect(await reasonOf(bindErpSource(clerk, source(bookId, { sourceRef: 'SO-5', documentDay: '2026-06-01' })))).toBe('ERP_PERIOD_NOT_OPEN');
        expect(await reasonOf(bindErpSource(clerk, source(bookId, { sourceRef: 'SO-5', lines: [] })))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(bindErpSource(clerk, source(bookId, { sourceRef: 'SO-5', lines: [{ label: 'x', netMinor: 1, vatRateBp: 500 }] })))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(bindErpSource(reader, source(bookId, { sourceRef: 'SO-5' })))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
    });

    test('the second approver starts off, is turned on once by a person, and is never turned off', async () => {
        const clerk = await ctxOf(T1, user.clerk);
        const admin = await ctxOf(T1, user.admin);
        const owner = await ctxOf(T1, user.owner);
        // OWNER and ADMIN hold the approver's key; EDITOR and READER do not.
        expect(await getErpCorrectionApproval(owner)).toMatchObject({ required: false, turnedOnAt: null, turnedOnByUserId: null, approvers: 2, approversWanted: 3 });
        // Somebody without a seat gives no approval, where ERP is bought by the seat (#6939).
        expect(await withSeatsFor(prisma, T1, 'ERP', [user.owner, user.clerk], async () => (await getErpCorrectionApproval(owner)).approvers)).toBe(1);
        expect(await reasonOf(turnOnErpCorrectionApproval(clerk))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
        expect(await reasonOf(turnOnErpCorrectionApproval({ ...owner, apiKeyId: 'key-1' }))).not.toBe('resolved');
        expect((await getErpCorrectionApproval(owner)).required).toBe(false);

        const both = await Promise.all([turnOnErpCorrectionApproval(admin), turnOnErpCorrectionApproval(admin)]);
        expect(both.map((r) => r.replayed).sort()).toEqual([false, true]);
        const on = await turnOnErpCorrectionApproval(owner);
        expect(on).toMatchObject({ required: true, turnedOnByUserId: user.admin, replayed: true });
        expect(await prisma.auditLog.count({ where: { tenantId: T1, action: 'ERP_CORRECTION_APPROVAL_TURNED_ON' } })).toBe(1);

        await expect(prisma.erpCorrectionApprovalRule.update({ where: { tenantId: T1 }, data: { turnedOnByUserId: user.owner } })).rejects.toThrow(/ERP_CORRECTION_APPROVAL_PERMANENT/);
        await expect(runInTenantContext(owner, (db) => db.erpCorrectionApprovalRule.deleteMany({ where: { tenantId: T1 } }))).rejects.toThrow(/permission denied/);
        // Another workspace has its own setting, still off.
        expect((await getErpCorrectionApproval(await ctxOf(T2, user.owner2))).required).toBe(false);
    });

    test('with the second approver on, correcting an external document takes two people besides the preparer', async () => {
        const clerk = await ctxOf(T1, user.clerk);
        const admin = await ctxOf(T1, user.admin);
        const owner = await ctxOf(T1, user.owner);
        const issuedOutside = async (sourceRef: string, ref: string) => {
            const b = await bindErpSource(clerk, source(bookId, { sourceRef, documentDay: '2026-02-12' }));
            await recordErpExternalResult(clerk, b.id, { outcome: 'ISSUED', externalDocumentRef: ref, expectedVersion: b.version });
        };
        await issuedOutside('SO-20', 'INV-20');
        const held = await bindErpSource(clerk, source(bookId, { sourceRef: 'SO-20', sourceRevision: 2, documentDay: '2026-03-08' }));
        expect(held).toMatchObject({ issuer: 'NATIVE_ERP', status: 'HELD_FOR_REVIEW', firstApprovedByUserId: null });

        const first = await reviewErpRoutedSource(owner, held.id, { decision: 'CONFIRMED', expectedVersion: held.version });
        expect(first).toMatchObject({ status: 'HELD_FOR_REVIEW', reviewCode: null, firstApprovedByUserId: user.owner, version: held.version + 1, awaitsSecondApproval: true, replayed: false });
        expect(await reviewErpRoutedSource(owner, held.id, { decision: 'CONFIRMED', expectedVersion: held.version })).toMatchObject({ awaitsSecondApproval: true, replayed: true });
        expect(await reasonOf(reviewErpRoutedSource(owner, held.id, { decision: 'CONFIRMED', expectedVersion: first.version }))).toBe('ERP_ROUTING_SECOND_APPROVER');
        expect(await reasonOf(reviewErpRoutedSource(admin, held.id, { decision: 'CONFIRMED', expectedVersion: held.version }))).toBe('ERP_STALE_VERSION');
        // Nothing is issued on one approval.
        expect(await reasonOf(issueErpSalesInvoice(clerk, {
            commandId: randomUUID(), routedSourceId: held.id, customerId: 'none', lines: LINES, issueDay: '2026-03-08', dueDay: '2026-03-20', paymentChannel: 'BANK_TRANSFER',
        }))).toBe('ERP_SOURCE_NOT_ISSUABLE');
        // The database holds the same line, and keeps the first approval as given.
        const stamp = { status: 'REVIEWED' as const, reviewCode: 'CONFIRMED', reviewedAt: new Date(), version: first.version + 1 };
        await expect(prisma.erpRoutedSource.update({ where: { id: held.id }, data: { ...stamp, reviewedByUserId: user.owner } })).rejects.toThrow(/ERP_ROUTING_SECOND_APPROVER|ErpRoutedSource_first_approval/);
        await expect(prisma.erpRoutedSource.update({ where: { id: held.id }, data: { firstApprovedByUserId: user.admin, version: first.version + 1 } })).rejects.toThrow(/ERP_SOURCE_FIXED/);
        const second = await reviewErpRoutedSource(admin, held.id, { decision: 'CONFIRMED', expectedVersion: first.version });
        expect(second).toMatchObject({ status: 'REVIEWED', reviewCode: 'CONFIRMED', firstApprovedByUserId: user.owner, reviewedByUserId: user.admin, awaitsSecondApproval: false });

        // One approval alone is refused by the database too, whoever gives it.
        await issuedOutside('SO-21', 'INV-21');
        const alone = await bindErpSource(clerk, source(bookId, { sourceRef: 'SO-21', sourceRevision: 2, documentDay: '2026-03-08' }));
        await expect(prisma.erpRoutedSource.update({ where: { id: alone.id }, data: { ...stamp, reviewedByUserId: user.admin, version: alone.version + 1 } })).rejects.toThrow(/ERP_ROUTING_SECOND_APPROVER/);
        // Voiding issues nothing, so one person voids it, and the next revision still corrects the external document.
        expect((await reviewErpRoutedSource(owner, alone.id, { decision: 'VOIDED', expectedVersion: alone.version })).reviewCode).toBe('VOIDED');
        const next = await bindErpSource(clerk, source(bookId, { sourceRef: 'SO-21', sourceRevision: 3, documentDay: '2026-03-09' }));
        expect(next).toMatchObject({ status: 'HELD_FOR_REVIEW', holdCode: 'CROSSES_CUTOVER' });
        expect((await reviewErpRoutedSource(owner, next.id, { decision: 'CONFIRMED', expectedVersion: next.version })).awaitsSecondApproval).toBe(true);

        // ERP's correction of its own document takes one reviewer, as before.
        const own = await bindErpSource(clerk, source(bookId, { sourceRef: 'SO-20', sourceRevision: 3, documentDay: '2026-03-09' }));
        expect(own).toMatchObject({ issuer: 'NATIVE_ERP', status: 'ROUTED' });
    });

    test('a correction held for a closed period still waits for the other issuer', async () => {
        const clerk = await ctxOf(T1, user.clerk);
        const owner = await ctxOf(T1, user.owner);
        const book = await createErpBook(clerk, { code: 'LATE', entityLabel: 'Synthetic Ltd', taxpayerId: '123456789', openingPeriod: '2026-01' });
        await openErpFiscalPeriod(clerk, book.id, { periodCode: '2026-02' });
        await openErpAreas(prisma, { tenantId: T1, bookId: book.id, ownerUserId: owner.userId, controllerUserId: clerk.userId });
        await createErpIssuerRoute(owner, book.id, { issuer: 'EXTERNAL_HANDOFF', effectiveFrom: '2026-01-01' });
        const earlier = await bindErpSource(clerk, source(book.id, { sourceRef: 'SO-30', documentDay: '2026-01-13' }));
        await createErpIssuerRoute(owner, book.id, { issuer: 'NATIVE_ERP', effectiveFrom: '2026-02-01' });
        for (const p of (await getErpBook(clerk, book.id)).periods.sort((x, y) => x.periodCode.localeCompare(y.periodCode))) {
            await closeErpFiscalPeriod(owner, p.id, { expectedVersion: p.version });
        }
        const late = await bindErpSource(clerk, source(book.id, { sourceRef: 'SO-30', sourceRevision: 2, documentDay: '2026-02-02' }));
        expect(late).toMatchObject({ issuer: 'NATIVE_ERP', holdCode: 'LATE_PRIOR_PERIOD' });
        expect(await reasonOf(reviewErpRoutedSource(owner, late.id, { decision: 'CONFIRMED', expectedVersion: late.version }))).toBe('ERP_EARLIER_REVISION_IN_FLIGHT');
        await recordErpExternalResult(clerk, earlier.id, { outcome: 'ISSUED', externalDocumentRef: 'INV-30', expectedVersion: earlier.version });
        expect((await reviewErpRoutedSource(owner, late.id, { decision: 'CONFIRMED', expectedVersion: late.version })).awaitsSecondApproval).toBe(true);
    });

    test('a late entry in a closed period is held, and an authority never lands in one', async () => {
        const clerk = await ctxOf(T1, user.clerk);
        const owner = await ctxOf(T1, user.owner);
        const jan = (await getErpBook(clerk, bookId)).periods.find((p) => p.periodCode === '2026-01')!;
        // The book is registered for VAT, so January would ask for its return first.
        await lockPeriodForTest(prisma, jan.id, user.owner);
        const late = await bindErpSource(clerk, source(bookId, { sourceKind: 'MANUAL_ENTRY', sourceRef: 'JE-1', documentDay: '2026-01-20' }));
        expect(late).toMatchObject({ issuer: 'EXTERNAL_HANDOFF', status: 'HELD_FOR_REVIEW', holdCode: 'LATE_PRIOR_PERIOD' });

        const side = await createErpBook(clerk, { code: 'SIDE', entityLabel: 'Synthetic Ltd', taxpayerId: '123456789', openingPeriod: '2026-01' });
        await openErpAreas(prisma, { tenantId: T1, bookId: side.id, ownerUserId: owner.userId, controllerUserId: clerk.userId });
        const sideJan = side.periods.find((p) => p.periodCode === '2026-01')!;
        await closeErpFiscalPeriod(owner, sideJan.id, { expectedVersion: sideJan.version });
        expect(await reasonOf(createErpIssuerRoute(owner, side.id, { issuer: 'NATIVE_ERP', effectiveFrom: '2026-01-15' }))).toBe('ERP_ROUTE_IN_CLOSED_PERIOD');
        expect(await reasonOf(bindErpSource(clerk, source(side.id, { sourceRef: 'SO-9', sourceRevision: 2, documentDay: '2026-03-05' })))).toBe('ERP_SOURCE_OTHER_BOOK');
    });

    test('a held external source a reviewer confirmed takes its document reference once, and nothing else does', async () => {
        const reader = await ctxOf(T1, user.reader);
        const clerk = await ctxOf(T1, user.clerk);
        const admin = await ctxOf(T1, user.admin);
        const owner = await ctxOf(T1, user.owner);
        // January is closed, so each of these is held on the external route.
        const held = async (sourceRef: string, decision?: 'CONFIRMED' | 'VOIDED') => {
            const b = await bindErpSource(clerk, source(bookId, { sourceRef, documentDay: '2026-01-21' }));
            expect(b).toMatchObject({ issuer: 'EXTERNAL_HANDOFF', status: 'HELD_FOR_REVIEW', holdCode: 'LATE_PRIOR_PERIOD' });
            return decision ? reviewErpRoutedSource(owner, b.id, { decision, expectedVersion: b.version }) : b;
        };
        const issued = (ref: string, expectedVersion: number) => ({ outcome: 'ISSUED' as const, externalDocumentRef: ref, expectedVersion });

        // Not before the review decides.
        const waiting = await held('SO-40');
        expect(await reasonOf(recordErpExternalResult(clerk, waiting.id, issued('INV-40', waiting.version)))).toBe('ERP_SOURCE_STATE');
        const confirmed = await reviewErpRoutedSource(owner, waiting.id, { decision: 'CONFIRMED', expectedVersion: waiting.version });
        expect(confirmed).toMatchObject({ status: 'REVIEWED', reviewCode: 'CONFIRMED', externalDocumentRef: null });

        // The same key as before the review, the version read, and an issued result only.
        expect(await reasonOf(recordErpExternalResult(reader, waiting.id, issued('INV-40', confirmed.version)))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
        expect(await reasonOf(recordErpExternalResult(clerk, waiting.id, issued('INV-40', waiting.version)))).toBe('ERP_STALE_VERSION');
        expect(await reasonOf(recordErpExternalResult(clerk, waiting.id, { outcome: 'UNRESOLVED', expectedVersion: confirmed.version }))).toBe('ERP_SOURCE_STATE');
        const done = await recordErpExternalResult(clerk, waiting.id, issued('INV-40', confirmed.version));
        expect(done).toMatchObject({
            status: 'REVIEWED', reviewCode: 'CONFIRMED', reviewedByUserId: user.owner, holdCode: 'LATE_PRIOR_PERIOD',
            externalDocumentRef: 'INV-40', version: confirmed.version + 1, replayed: false,
        });
        const audits = await prisma.auditLog.findMany({ where: { tenantId: T1, action: 'ERP_SOURCE_EXTERNAL_CONFIRMED', entityId: waiting.id }, select: { detailsJson: true } });
        expect(audits).toHaveLength(1);
        expect(audits[0].detailsJson).toMatchObject({ afterReview: true });

        // The same reference replays, whoever repeats it; another one never replaces it.
        for (const v of [confirmed.version, done.version]) {
            expect(await recordErpExternalResult(admin, waiting.id, issued('INV-40', v))).toMatchObject({ replayed: true, version: done.version });
            expect(await reasonOf(recordErpExternalResult(clerk, waiting.id, issued('INV-41', v)))).toBe('ERP_EXTERNAL_RESULT_DIFFERS');
        }
        // Two different references at once: one is kept, the other is told so.
        const race = await held('SO-41', 'CONFIRMED');
        const both = await Promise.all(['INV-41A', 'INV-41B'].map((r) => reasonOf(recordErpExternalResult(clerk, race.id, issued(r, race.version)))));
        expect(both.sort()).toEqual(['ERP_EXTERNAL_RESULT_DIFFERS', 'resolved']);

        // A voided source never takes one, and ERP's own never does.
        const voided = await held('SO-42', 'VOIDED');
        expect(await reasonOf(recordErpExternalResult(clerk, voided.id, issued('INV-42', voided.version)))).toBe('ERP_SOURCE_STATE');
        const native = await prisma.erpRoutedSource.findFirstOrThrow({ where: { tenantId: T1, issuer: 'NATIVE_ERP', status: 'REVIEWED', reviewCode: 'CONFIRMED' } });
        expect(await reasonOf(recordErpExternalResult(clerk, native.id, issued('INV-43', native.version)))).toBe('ERP_SOURCE_NOT_EXTERNAL');

        // It counts as issued outside: ERP's correction of it takes two people.
        const correction = await bindErpSource(clerk, source(bookId, { sourceRef: 'SO-40', sourceRevision: 2, documentDay: '2026-03-10' }));
        expect(correction).toMatchObject({ issuer: 'NATIVE_ERP', status: 'HELD_FOR_REVIEW', holdCode: 'CROSSES_CUTOVER' });
        expect(await reviewErpRoutedSource(owner, correction.id, { decision: 'CONFIRMED', expectedVersion: correction.version })).toMatchObject({ status: 'HELD_FOR_REVIEW', awaitsSecondApproval: true });

        // The database admits exactly that move.
        const put = (id: string, data: Record<string, unknown>) => prisma.erpRoutedSource.update({ where: { id }, data });
        const open = await held('SO-44', 'CONFIRMED');
        const next = open.version + 1;
        await expect(put(open.id, { externalDocumentRef: 'INV-44', version: next + 1 })).rejects.toThrow(/ERP_SOURCE_FIXED/);
        await expect(put(open.id, { version: next })).rejects.toThrow(/ERP_SOURCE_FIXED/);
        await expect(put(open.id, { externalDocumentRef: 'INV-44', version: next, status: 'EXTERNAL_CONFIRMED' })).rejects.toThrow(/ERP_SOURCE_FIXED/);
        await expect(put(open.id, { externalDocumentRef: 'INV-44', version: next, reviewedByUserId: user.admin })).rejects.toThrow(/ERP_SOURCE_FIXED/);
        await expect(put(open.id, { externalDocumentRef: 'INV-44', version: next, holdCode: 'CROSSES_CUTOVER' })).rejects.toThrow(/ERP_SOURCE_FIXED/);
        await expect(put(open.id, { externalDocumentRef: 'INV-44', version: next, grossMinor: 1 })).rejects.toThrow(/ERP_SOURCE_FIXED/);
        await expect(put(voided.id, { externalDocumentRef: 'INV-42', version: voided.version + 1 })).rejects.toThrow(/ERP_SOURCE_FIXED/);
        await expect(put(native.id, { externalDocumentRef: 'INV-43', version: native.version + 1 })).rejects.toThrow(/ERP_SOURCE_FIXED/);
        await expect(put(waiting.id, { externalDocumentRef: 'INV-41', version: done.version + 1 })).rejects.toThrow(/ERP_SOURCE_FIXED/);
        await expect(put(waiting.id, { externalDocumentRef: null, version: done.version + 1 })).rejects.toThrow(/ERP_SOURCE_FIXED/);
        const undecided = await held('SO-45');
        await expect(put(undecided.id, {
            status: 'REVIEWED', reviewCode: 'CONFIRMED', reviewedByUserId: user.owner, reviewedAt: new Date(), externalDocumentRef: 'INV-45', version: undecided.version + 1,
        })).rejects.toThrow(/a review records no document reference/);
        expect((await put(open.id, { externalDocumentRef: 'INV-44', version: next })).externalDocumentRef).toBe('INV-44');
    });

    test('the database refuses what the usecases refuse', async () => {
        const clerk = await ctxOf(T1, user.clerk);
        const routes = await prisma.erpIssuerRoute.findMany({ where: { bookId }, orderBy: { revision: 'asc' } });
        await expect(prisma.erpIssuerRoute.update({ where: { id: routes[0].id }, data: { issuer: 'NATIVE_ERP' } })).rejects.toThrow(/ERP_ROUTE_FIXED/);
        await expect(prisma.erpIssuerRoute.create({
            data: { tenantId: T1, bookId, revision: routes.length + 1, issuer: 'EXTERNAL_HANDOFF', effectiveFrom: new Date('2026-02-01T00:00:00Z'), createdByUserId: user.owner },
        })).rejects.toThrow(/ERP_ROUTE_OVERLAP/);
        const bound = await prisma.erpRoutedSource.findFirst({ where: { bookId, sourceRef: 'SO-9' } });
        await expect(prisma.erpRoutedSource.update({ where: { id: bound!.id }, data: { issuer: 'EXTERNAL_HANDOFF' } })).rejects.toThrow(/ERP_SOURCE_FIXED/);
        await expect(prisma.erpRoutedSource.create({
            data: {
                tenantId: T1, bookId, routeId: routes[0].id, issuer: 'EXTERNAL_HANDOFF', sourceKind: 'NATIVE_ORDER', sourceRef: 'SO-77',
                sourceRevision: 1, sourceHash: 'a'.repeat(64), contractVersion: 'erp-source/1', eventId: `evt-${randomUUID()}`,
                documentDay: new Date('2026-03-10T00:00:00Z'), currency: 'EUR', grossMinor: 100, status: 'ROUTED', boundByUserId: user.clerk,
            },
        })).rejects.toThrow(/ERP_SOURCE_ROUTE_MISMATCH/);
        await expect(runInTenantContext(clerk, (db) => db.erpRoutedSource.deleteMany({ where: { id: bound!.id } }))).rejects.toThrow(/permission denied/);
        await expect(runInTenantContext(clerk, (db) => db.erpIssuerRoute.deleteMany({ where: { id: routes[0].id } }))).rejects.toThrow(/permission denied/);
    });

    test('another workspace sees nothing, and a workspace without ERP reaches nothing', async () => {
        const owner = await ctxOf(T1, user.owner);
        const owner2 = await ctxOf(T2, user.owner2);
        const owner3 = await ctxOf(T3, user.owner3);
        const mine = await listErpRoutedSources(owner);
        expect(mine.length).toBeGreaterThan(0);
        expect(await listErpRoutedSources(owner2)).toEqual([]);
        expect(await reasonOf(getErpRouting(owner2, bookId))).toBe('status-404');
        expect(await reasonOf(reviewErpRoutedSource(owner2, mine[0].id, { decision: 'CONFIRMED', expectedVersion: mine[0].version }))).toBe('status-404');
        expect(await reasonOf(bindErpSource(owner2, source(bookId, { sourceRef: 'SO-X' })))).toBe('status-404');
        expect(await reasonOf(listErpRoutedSources(owner3))).not.toBe('resolved');
    });
});
