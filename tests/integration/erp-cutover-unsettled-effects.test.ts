/**
 * P27 — THE ONE READER OF UNCONFIRMED EFFECTS (Inflect Business), against the
 * real database: every register it reads, the grace each one is given, the
 * deadline and the owner it names, and what a reader without the restricted
 * keys is told.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { rawRows } from '../helpers/erp-raw-rows';
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { createErpBook } from '@/app-layer/usecases/erp/books';
import { listUnsettledErpEffects, readUnsettledErpEffectsInTx } from '@/app-layer/usecases/erp/cutover/unsettled-effects';

const prisma: PrismaClient = prismaTestClient();
const w = ledgerWorld(prisma, 'erpunset', { explicitT1: true });
const NOW = new Date('2026-06-15T09:00:00.000Z');
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);
const day = (d: string) => new Date(`${d}T00:00:00.000Z`);
const hash = 'a'.repeat(64);
let owner: RequestContext;
let bookId: string;
let otherBook: string;

const read = (id?: string, ctx = owner, now = NOW) => runInTenantContext(ctx, (db) => readUnsettledErpEffectsInTx(db, ctx.tenantId, { bookId: id, now }));
const withKeys = (ctx: RequestContext, erp: Partial<RequestContext['appPermissions']['erp']>): RequestContext => ({
    ...ctx, appPermissions: { ...ctx.appPermissions, erp: { ...ctx.appPermissions.erp, ...erp } },
});

const TABLES = [
    'ErpPaymentDispatch', 'ErpPaymentInstruction', 'ErpPaymentBatch', 'ErpFilingAttempt', 'ErpDeclarationAttempt', 'ErpDeclaration', 'ErpNoiCertificate',
    'ErpEmploymentSubmission', 'ErpEmployment', 'ErpRoutedSource', 'ErpLostEffect', 'ErpTaxPackage', 'ErpFilingObligation',
];
const wipe = () => prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
    for (const t of TABLES) await tx.$executeRawUnsafe(`DELETE FROM "${t}" WHERE "tenantId" = ANY($1)`, w.tenants);
});

beforeAll(async () => {
    await w.setUp();
    owner = await w.ctxOf(w.T1, 'owner');
    const book = async (code: string) => (await createErpBook(owner, { code, entityLabel: 'Company', taxpayerId: '123456789', openingPeriod: '2026-01' })).id;
    bookId = await book('B1');
    otherBook = await book('B2');
});
afterEach(wipe);
afterAll(async () => {
    await w.tearDown([]);
    await prisma.$disconnect();
});

const batch = (over: Record<string, unknown> = {}) => ['ErpPaymentBatch', {
    id: `batch-${over.key ?? 'a'}-${w.T1}`, tenantId: w.T1, bookId, batchKind: 'SUPPLIER', currency: 'EUR', executionDay: day('2026-06-10'), batchStatus: 'RELEASED',
    preparedByUserIds: [w.user.clerk], contentHash: hash, limitId: 'limit', submittedByUserId: w.user.clerk, submittedAt: ago(75), approvedAt: ago(74), approvalExpiresAt: ago(0),
    releasedByUserId: w.user.controller, releasedAt: ago(72), ...over,
}] as const;
const line = (batchKey: string, over: Record<string, unknown> = {}) => ['ErpPaymentInstruction', {
    tenantId: w.T1, bookId, batchId: `batch-${batchKey}-${w.T1}`, itemKind: 'OPEN_ITEM', openItemId: 'x', currency: 'EUR', lineState: 'UNKNOWN', holdOwnerUserId: w.user.owner, endToEndRef: `P-${batchKey.toUpperCase()}-0000001`, createdAt: ago(72), ...over,
}] as const;

describe('the reader of unconfirmed effects', () => {
    it('finds every register, with its deadline, its owner and what it is about', async () => {
        const T = { tenantId: w.T1 };
        const attempt = { ...T, bookId, adapterCode: 'A', attemptChannel: 'PORTAL_HANDOFF', packetHash: hash, contentHash: hash, ownerUserId: w.user.clerk, dispatchedAt: ago(30), dispatchedByUserId: w.user.clerk };
        await rawRows(prisma, [
            batch(),
            line('a', { id: `line-a-${w.T1}`, lastNoticeAt: ago(50) }),
            ['ErpPaymentDispatch', { ...T, batchId: `batch-a-${w.T1}`, channel: 'PROVIDER', provider: 'SYNTHETIC', contentHash: hash, sentByUserId: w.user.controller, createdAt: ago(72) }],
            ['ErpFilingObligation', { ...T, id: `cit-${w.T1}`, bookId, service: 'CIT_ANNUAL_RETURN', periodLabel: '2025', deadline: day('2026-06-30'), status: 'HANDED_OFF', authorityId: 'x', handedOffAt: ago(30), handedOffByUserId: w.user.clerk, updatedAt: NOW }],
            ['ErpFilingAttempt', { ...attempt, filingId: `cit-${w.T1}`, filingService: 'CIT_ANNUAL_RETURN', attemptStatus: 'DISPATCHING' }],
            ['ErpFilingObligation', { ...T, id: `vat-${w.T1}`, bookId, service: 'VAT_RETURN', periodLabel: '2026-05', deadline: day('2026-06-14'), status: 'HANDED_OFF', authorityId: 'x', handedOffAt: ago(30), handedOffByUserId: w.user.clerk, updatedAt: NOW }],
            ['ErpDeclaration', { ...T, id: `decl-${w.T1}`, bookId, declarationKind: 'CONTRIBUTIONS', periodLabel: '2026-05', declarationStatus: 'APPROVED', dueOn: day('2026-06-25'), sourceHash: hash, contentHash: hash, rulesHash: hash, blockerCount: 0, submittedByUserId: w.user.clerk, submittedAt: ago(60), decidedByUserId: w.user.controller, decidedAt: ago(50) }],
            ['ErpDeclarationAttempt', { ...attempt, declarationId: `decl-${w.T1}`, attemptService: 'NAP_D1', attemptStatus: 'UNKNOWN' }],
            ['ErpEmployment', { ...T, id: `emp-${w.T1}`, bookId, timeZone: 'Europe/Sofia', employmentNumber: 'E-0001', updatedAt: NOW }],
            ['ErpEmploymentSubmission', { ...T, employmentId: `emp-${w.T1}`, eventId: 'ev', submissionKind: 'INITIAL', status: 'READY', submitBy: day('2026-06-16'), handedOffAt: ago(30), handedOffByUserId: w.user.clerk, approvedByUserId: w.user.owner, approvedAt: ago(40), validatedAt: ago(41), authorityId: 'x', updatedAt: NOW }],
            ['ErpRoutedSource', { ...T, bookId, issuer: 'EXTERNAL_HANDOFF', sourceKind: 'CRM_INVOICE_REQUEST', contractVersion: 'crm-invoice-request/1', currency: 'EUR', status: 'HELD_FOR_REVIEW', holdCode: 'EXTERNAL_RESULT_UNRESOLVED', boundByUserId: w.user.clerk, sourceHash: hash, updatedAt: ago(5) }],
            ['ErpLostEffect', { ...T, bookId, effectKind: 'SALES_DOCUMENT', documentNumber: 7, createdAt: ago(1) }],
        ]);
        const { effects, truncated } = await read(bookId);
        expect(truncated).toBe(false);
        expect(effects.map((e) => [e.kind, e.state, e.dueOn, e.overdue, e.ownerUserId, e.access])).toEqual([
            ['PAYMENT_DISPATCH', 'UNKNOWN', '2026-06-10', true, w.user.controller, 'TREASURY'],
            ['PAYMENT_LINE', 'UNKNOWN', '2026-06-10', true, w.user.owner, 'TREASURY'],
            ['FILING_HANDOFF', 'HANDED_OFF', '2026-06-14', true, w.user.clerk, 'BOOKS'],
            ['REGISTER_RECORD', 'READY', '2026-06-16', false, w.user.clerk, 'PAYROLL'],
            ['LOST_EFFECT', 'OPEN', '2026-06-16', false, null, 'BOOKS'],
            ['EXTERNAL_INVOICE', 'UNKNOWN', '2026-06-20', false, w.user.clerk, 'BOOKS'],
            ['DECLARATION_ATTEMPT', 'UNKNOWN', '2026-06-25', false, w.user.clerk, 'PAYROLL'],
            ['FILING_ATTEMPT', 'UNKNOWN', '2026-06-30', false, w.user.clerk, 'BOOKS'],
        ]);
        expect(effects.filter((e) => e.kind.startsWith('PAYMENT')).map((e) => e.subjectId)).toEqual([`batch-a-${w.T1}`, `batch-a-${w.T1}`]);
        expect((await read(otherBook)).effects).toEqual([]);
        expect((await read()).effects).toHaveLength(8);

        // Nobody without the keys learns what the rest is, only how much of it there is.
        const plain = await listUnsettledErpEffects(owner, { bookId }, NOW);
        expect(plain.effects.map((e) => e.kind)).toEqual(['FILING_HANDOFF', 'LOST_EFFECT', 'EXTERNAL_INVOICE', 'FILING_ATTEMPT']);
        expect(plain.withheld).toEqual({ count: 4, overdue: 2 });
        const payroll = await listUnsettledErpEffects(withKeys(owner, { payroll_view: true, treasury_view: true }), { bookId }, NOW);
        expect([payroll.effects.length, payroll.withheld.count]).toEqual([8, 0]);
    });

    it('waits for the grace, and for the day a bank file is to be paid', async () => {
        const T = { tenantId: w.T1 };
        await rawRows(prisma, [
            batch({ key: 'fresh', id: `batch-fresh-${w.T1}`, batchNumber: 2, executionDay: day('2026-06-15') }),
            line('fresh', { lineState: 'DISPATCHED' }),
            ['ErpPaymentDispatch', { ...T, batchId: `batch-fresh-${w.T1}`, channel: 'PROVIDER', provider: 'SYNTHETIC', contentHash: hash, sentByUserId: w.user.controller, createdAt: new Date(NOW.getTime() - 60_000) }],
            ['ErpFilingAttempt', { ...T, bookId, filingId: 'f', filingService: 'SAF_T', adapterCode: 'A', attemptChannel: 'PORTAL_HANDOFF', packetHash: hash, ownerUserId: w.user.clerk, attemptStatus: 'DISPATCHING', dispatchedAt: ago(2), dispatchedByUserId: w.user.clerk }],
            ['ErpFilingObligation', { ...T, bookId, service: 'VAT_RETURN', periodLabel: '2026-05', deadline: day('2026-06-14'), status: 'HANDED_OFF', authorityId: 'x', handedOffAt: ago(2), handedOffByUserId: w.user.clerk, updatedAt: NOW }],
        ]);
        expect((await read(bookId)).effects).toEqual([]);
        const later = await read(bookId, owner, new Date(NOW.getTime() + 24 * 3_600_000));
        expect(later.effects.map((e) => [e.kind, e.state]).sort()).toEqual([
            ['FILING_ATTEMPT', 'UNKNOWN'], ['FILING_HANDOFF', 'HANDED_OFF'], ['PAYMENT_DISPATCH', 'UNKNOWN'], ['PAYMENT_LINE', 'DISPATCHED'],
        ]);
    });

    it('leaves out what a person or an authority already answered', async () => {
        const T = { tenantId: w.T1 };
        const vat = (periodLabel: string) => ['ErpFilingObligation', { ...T, bookId, service: 'VAT_RETURN', periodLabel, deadline: day('2026-06-14'), status: 'HANDED_OFF', authorityId: 'x', handedOffAt: ago(100), handedOffByUserId: w.user.clerk, updatedAt: NOW }] as const;
        const pack = (periodCode: string, packageStatus: string, over: Record<string, unknown> = {}) => ['ErpTaxPackage', {
            ...T, bookId, taxService: 'VAT_RETURN', periodCode, currency: 'EUR', packageStatus, rulesetHash: hash, inputHash: hash, manifestHash: hash, packetHash: hash,
            submittedByUserId: w.user.clerk, submittedAt: ago(130), approvedByUserId: w.user.owner, approvedAt: ago(120), blockerCount: 0, ...over,
        }] as const;
        await rawRows(prisma, [
            // Each payment of the batch was settled by hand, so the batch itself is answered too.
            batch(), line('a', { lineState: 'REJECTED', stateCode: 'AC04', holdOwnerUserId: null }),
            ['ErpPaymentDispatch', { ...T, batchId: `batch-a-${w.T1}`, channel: 'PROVIDER', provider: 'SYNTHETIC', contentHash: hash, sentByUserId: w.user.controller, createdAt: ago(72) }],
            vat('2026-03'), pack('2026-03', 'RECEIVED', { incomingNumber: 'N-1', receivedAt: ago(90) }),
            // Refused, and the new one was approved after the handoff: it is not the one that left.
            vat('2026-04'), pack('2026-04', 'REJECTED', { incomingNumber: 'N-2', receivedAt: ago(90) }), pack('2026-04', 'APPROVED', { revision: 2, approvedAt: ago(10) }),
            vat('2026-05'), pack('2026-05', 'APPROVED'),
        ]);
        const { effects } = await read(bookId);
        expect(effects.map((e) => e.kind)).toEqual(['FILING_HANDOFF']);
        const left = await prisma.erpFilingObligation.findUniqueOrThrow({ where: { id: effects[0].id } });
        expect(left.periodLabel).toBe('2026-05');
    });

    it('says when a register held more than it reads', async () => {
        await prisma.erpLostEffect.createMany({
            data: Array.from({ length: 501 }, (_, i) => ({ tenantId: w.T1, holdId: 'h', bookId, effectKind: 'SALES_DOCUMENT', documentNumber: i + 1, effectReference: `r-${i}`, happenedOn: day('2026-06-01') })),
        });
        const got = await read(bookId);
        expect([got.effects.length, got.truncated]).toEqual([500, true]);
    });

    it('is refused without the books key, and another workspace\'s book is not found', async () => {
        const none = { ...owner, appPermissions: { ...owner.appPermissions, erp_accounting: { ...owner.appPermissions.erp_accounting, view: false } } };
        expect(await reasonOf(listUnsettledErpEffects(none, {}))).toBe('ERP_VIEW_REQUIRED');
        expect(await reasonOf(listUnsettledErpEffects(await w.ctxOf(w.T2, 'owner2'), { bookId }))).toBe('status-404');
    });
});
