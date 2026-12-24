/**
 * P27 — WHAT LEAVES THE COMPANY ASKS WHO THE WRITER IS (Inflect Business),
 * against the real database with row-level security live: sales documents,
 * reminders, payments and cash. Filings, stock and payroll have suites of
 * their own beside this one.
 *
 * Each act is refused while the former system still does it and while the
 * area is frozen, and what leaves is refused in a rehearsal too. An act that
 * was already done answers the same after the area went back, and what only
 * records an outcome is never refused.
 */
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld } from '../helpers/erp-ledger-fixture';
import { cmd, CODES, postedInvoice } from '../helpers/erp-bank-fixture';
import { paymentBook, paymentTables, type PaymentBook } from '../helpers/erp-payment-fixture';
import { stockCommand, stockTables, stockWorld, type StockWorld } from '../helpers/erp-stock-fixture';
import { openErpAreas } from '../helpers/erp-cutover-fixture';
import { effectGate, refusalOf } from '../helpers/erp-cutover-guard';
import type { RequestContext } from '@/app-layer/types';
import { placeModuleDispatchHoldInTx } from '@/app-layer/automation/module-dispatch-hold';
import { createErpBook, decideErpAccountingPolicy, draftErpAccountingPolicy, openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { createErpCashBox } from '@/app-layer/usecases/erp/cash-boxes';
import { decideErpCashVoucher, proposeErpCashVoucher } from '@/app-layer/usecases/erp/cash-vouchers';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { addErpTaxRegistration, createErpCustomer } from '@/app-layer/usecases/erp/master-records';
import { runErpDueReminders } from '@/app-layer/usecases/erp/open-items';
import { decideErpPaymentBatch } from '@/app-layer/usecases/erp/payment-approvals';
import { exportErpPaymentFile, releaseErpPaymentBatch } from '@/app-layer/usecases/erp/payment-dispatch';
import { recordErpPaymentNotice } from '@/app-layer/usecases/erp/payment-notices';
import { bindErpSource, createErpIssuerRoute, type ErpSourceInput } from '@/app-layer/usecases/erp/routing';
import { issueErpSalesInvoice, issueErpSalesNote, renderErpSalesDocument, voidErpSalesDocument } from '@/app-layer/usecases/erp/sales-documents';
import { receiveErpStock } from '@/app-layer/usecases/erp/stock-movements';
import { REHEARSAL_MARK } from '@/lib/erp/cutover/test-mark';

jest.mock('@/lib/erp/stock-brake', () => ({ ERP_STOCK_WRITES_ACTIVE: true }));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpcg');
const LINES = [{ label: 'Service', netMinor: 10000, vatRateBp: 2000 }];
const DAY = '2026-02-10';
let b: PaymentBook;
let stock: StockWorld;
let gate: ReturnType<typeof effectGate>;
let clerk: RequestContext;
let owner: RequestContext;
let seq = 0;

/** A sale waiting for its invoice, and the command that issues it. */
async function sale(ctx = clerk, bookId = b.bookId, customerId = b.customerId, over: Partial<ErpSourceInput> = {}) {
    const s = await bindErpSource(ctx, {
        bookId, eventId: `evt-${randomUUID()}`, sourceKind: 'NATIVE_ORDER', sourceRef: `GS-${++seq}`, sourceRevision: 1,
        contractVersion: 'erp-source/1', documentDay: DAY, currency: 'EUR', lines: LINES, ...over,
    });
    return { commandId: cmd(), routedSourceId: s.id, lines: LINES, customerId, issueDay: DAY, dueDay: '2026-04-30', paymentChannel: 'BANK_TRANSFER' as const };
}
const invoiced = async () => issueErpSalesInvoice(clerk, await sale());
/** Do it again after the area went back to the former system. */
async function afterReturn<T>(domain: 'SALES' | 'PAYMENTS', again: () => Promise<T>): Promise<T> {
    await gate.returned(domain);
    try {
        return await again();
    } finally {
        await gate.frozen(domain);
        await gate.native(domain);
    }
}
async function book(ctx: { clerk: RequestContext; owner: RequestContext }, code: string, prefix = ''): Promise<string> {
    const { id } = await createErpBook(ctx.clerk, { code, entityLabel: 'Synthetic Ltd', taxpayerId: '123456781', openingPeriod: '2026-01' });
    await openErpFiscalPeriod(ctx.clerk, id, { periodCode: '2026-02' });
    const draft = await draftErpAccountingPolicy(ctx.clerk, id, { effectiveFrom: '2026-01-01', vatStatus: 'REGISTERED', documentSeries: [{ documentKind: 'INVOICE', prefix, nextNumber: 41 }] });
    await decideErpAccountingPolicy(ctx.owner, draft.id, { decision: 'APPROVE', contentHash: draft.contentHash });
    return id;
}
const route = (ctx: RequestContext, bookId: string) => createErpIssuerRoute(ctx, bookId, { issuer: 'NATIVE_ERP', effectiveFrom: '2026-01-01' });

beforeAll(async () => {
    await w.setUp();
    b = await paymentBook(prisma, w, { opening: '5000.00' });
    stock = await stockWorld(prisma, w);
    gate = effectGate(prisma, { tenantId: w.T1, bookId: b.bookId, ownerUserId: w.user.owner, controllerUserId: w.user.controller });
    [clerk, owner] = [await b.clerk(), await b.owner()];
});
afterAll(async () => {
    await w.tearDown([
        ...stockTables(prisma),
        (q) => prisma.erpDueReminder.deleteMany(q),
        (q) => prisma.erpCashVoucher.deleteMany(q),
        (q) => prisma.erpCashBox.deleteMany(q),
        (q) => prisma.erpNumberFloor.deleteMany(q),
        (q) => prisma.moduleDispatchHold.deleteMany(q),
        ...paymentTables(prisma),
    ]);
    await prisma.$disconnect();
});

describe('sales', () => {
    test('an invoice waits for the cutover, and the same command still answers after the area went back', async () => {
        const command = await sale();
        const doc = await gate.refusesUntilNative('SALES', 'ISSUE', () => issueErpSalesInvoice(clerk, command));
        expect(doc).toMatchObject({ status: 'ISSUED', replayed: false });
        const other = await sale();
        await afterReturn('SALES', async () => {
            expect(await issueErpSalesInvoice(clerk, command)).toMatchObject({ id: doc.id, documentNumber: doc.documentNumber, replayed: true });
            expect(await refusalOf(issueErpSalesInvoice(clerk, other))).toMatchObject({ reason: 'ERP_AUTHORITY_EXTERNAL' });
        });
    });

    test('a refused invoice took no number', async () => {
        const [before, command] = [await invoiced(), await sale()];
        await gate.refusesUntilNative('SALES', 'ISSUE', async () => {
            const doc = await issueErpSalesInvoice(clerk, command);
            expect(Number(doc.documentNumber)).toBe(Number(before.documentNumber) + 1);
        });
    });

    test('a note and a void wait for it too', async () => {
        const [inv, wrong] = [await invoiced(), await invoiced()];
        const command = { commandId: cmd(), kind: 'CREDIT_NOTE' as const, lines: [{ label: 'Return', netMinor: 4000, vatRateBp: 2000 }], noteReason: 'RETURN' as const, taxPointDay: DAY, issueDay: DAY, paymentChannel: 'BANK_TRANSFER' as const };
        const note = await gate.refusesUntilNative('SALES', 'ISSUE', () => issueErpSalesNote(clerk, inv.id, command));
        const cancel = () => voidErpSalesDocument(clerk, wrong.id, { expectedVersion: 1, voidCode: 'DUPLICATE' });
        expect(await gate.refusesUntilNative('SALES', 'ISSUE', cancel)).toMatchObject({ status: 'VOIDED', replayed: false });
        await afterReturn('SALES', async () => {
            expect(await issueErpSalesNote(clerk, inv.id, command)).toMatchObject({ id: note.id, replayed: true });
            expect(await cancel()).toMatchObject({ status: 'VOIDED', replayed: true });
        });
    });

    test('a reminder is written to nobody the former system still writes to', async () => {
        await postedInvoice(prisma, clerk, b);
        const run = () => runErpDueReminders(clerk, b.bookId, { asOfDay: '2026-03-01' });
        expect(await gate.refusesUntilNative('SALES', 'SEND', run)).toMatchObject({ written: 1, sent: 1 });
        // With nobody left to remind there is nothing to refuse.
        await afterReturn('SALES', async () => expect(await runErpDueReminders(clerk, b.bookId, { asOfDay: '2026-02-03' })).toMatchObject({ written: 0, sent: 0 }));
    });
});

describe('payments and cash', () => {
    test('a batch is prepared before the cutover and approved, sent and handed out after it', async () => {
        const [item, payee] = [await b.payable('G-1', '50.00'), await b.payee('Alfa EOOD')];
        // Preparing, submitting and sending back stay open.
        const early = await afterReturn('PAYMENTS', async () => {
            const back = await b.prepared([b.line(item, payee, '50.00')]);
            expect(await decideErpPaymentBatch(owner, back.id, { expectedVersion: back.version, decision: 'RETURN', contentHash: back.contentHash as string, returnCode: 'WRONG_AMOUNT' })).toMatchObject({ replayed: false });
            return back;
        });
        expect((await prisma.erpPaymentBatch.findUniqueOrThrow({ where: { id: early.id } })).batchStatus).toBe('PREPARED');
        const second = await b.payable('G-2', '60.00');
        const s = await b.prepared([b.line(second, payee, '60.00')]);

        const approve = () => decideErpPaymentBatch(owner, s.id, { expectedVersion: s.version, decision: 'APPROVE', contentHash: s.contentHash as string });
        const approved = await gate.refusesUntilNative('PAYMENTS', 'ISSUE', approve);
        expect(approved).toMatchObject({ replayed: false, batch: { status: 'APPROVED' } });
        const release = () => releaseErpPaymentBatch(owner, s.id, { expectedVersion: approved.batch.version, channel: 'BANK_FILE' });
        expect(await gate.refusesUntilNative('PAYMENTS', 'SEND', release)).toMatchObject({ replayed: false, batch: { status: 'RELEASED' } });
        const file = () => exportErpPaymentFile(clerk, s.id);
        expect((await gate.refusesUntilNative('PAYMENTS', 'SEND', file)).body).toContain('60.00');

        await afterReturn('PAYMENTS', async () => {
            expect(await release()).toMatchObject({ replayed: true });
            expect(await refusalOf(file())).toMatchObject({ reason: 'ERP_AUTHORITY_EXTERNAL' });
            // What the bank did with money that already left is always written down.
            const line = await prisma.erpPaymentInstruction.findFirstOrThrow({ where: { batchId: s.id } });
            await recordErpPaymentNotice(clerk, line.id, { expectedVersion: line.version, state: 'ACCEPTED', at: new Date().toISOString(), evidenceRef: 'BANK-1', commandId: cmd() });
            expect((await prisma.erpPaymentInstruction.findUniqueOrThrow({ where: { id: line.id } })).lineState).toBe('ACCEPTED');
        });
    });

    test('a second approval of a batch replays after the area went back', async () => {
        const batch = await b.prepared([b.line(await b.payable('G-3', '70.00'), await b.payee('Beta EOOD'), '70.00')]);
        const approve = () => decideErpPaymentBatch(owner, batch.id, { expectedVersion: batch.version, decision: 'APPROVE', contentHash: batch.contentHash as string });
        await approve();
        await afterReturn('PAYMENTS', async () => expect(await approve()).toMatchObject({ replayed: true }));
    });

    test('money leaves a drawer only once the cash is ERP\'s; a voucher is written and rejected before that', async () => {
        const account = async (code: string) => (await createErpAccount(clerk, b.bookId, { code, label: 'Cash desk', nature: 'DEBIT', kind: 'POSTING', effectiveFrom: '2026-01-01' })).id;
        const box = await createErpCashBox(clerk, b.bookId, { boxLabel: 'Front desk', currency: 'EUR', ledgerAccountId: await account('501'), custodianUserId: w.user.controller });
        const { id: counterAccountId } = await prisma.erpAccount.findFirstOrThrow({ where: { tenantId: w.T1, bookId: b.bookId, code: CODES.transit } });
        const propose = async () => (await proposeErpCashVoucher(clerk, b.bookId, { commandId: cmd(), cashBoxId: box.id, kind: 'RECEIPT', amount: '20.00', day: DAY, counterAccountId, memo: 'Desk money' })).voucher;
        const voucher = await propose();
        const decide = () => decideErpCashVoucher(owner, voucher.id, { expectedVersion: 1, decision: 'APPROVE' });
        expect(await gate.refusesUntilNative('PAYMENTS', 'ISSUE', decide)).toMatchObject({ replayed: false, voucher: { status: 'APPROVED' } });
        await afterReturn('PAYMENTS', async () => {
            expect(await decide()).toMatchObject({ replayed: true });
            const mistake = await propose();
            expect(await decideErpCashVoucher(owner, mistake.id, { expectedVersion: 1, decision: 'REJECT', rejectCode: 'WRONG_AMOUNT' })).toMatchObject({ voucher: { status: 'REJECTED' } });
        });
    });
});

describe('after a restore', () => {
    test('nothing is issued, paid or moved until the hold is lifted, and what was done still answers', async () => {
        const done = await sale();
        await issueErpSalesInvoice(clerk, done);
        const waiting = await sale();
        const item = await stock.item();
        // Stock is recorded with no cutover at all.
        await gate.returned('STOCK');
        const house = await stock.erpWarehouse();
        const receive = (commandId: string) => receiveErpStock(clerk, { warehouseId: house.id, lines: [{ itemId: item.id, binId: house.a1, quantity: '3' }], commandId });
        const received = stockCommand();
        await receive(received);
        expect(await stock.balance(house.id, item.id)).toBe('3/0');

        const now = new Date();
        await prisma.$transaction((tx) => placeModuleDispatchHoldInTx(tx, { tenantId: w.T1, module: 'ERP', reason: 'RESTORE', restoredFromAt: new Date(now.getTime() - 60_000), manifest: {}, now }));
        const held = { status: 409, reason: 'MODULE_DISPATCH_HELD' };
        expect(await refusalOf(issueErpSalesInvoice(clerk, waiting))).toEqual(held);
        expect(await refusalOf(receive(stockCommand()))).toEqual(held);
        expect(await issueErpSalesInvoice(clerk, done)).toMatchObject({ replayed: true });
        expect(await refusalOf(receive(received))).toBe('done');
        expect(await stock.balance(house.id, item.id)).toBe('3/0');
        await prisma.moduleDispatchHold.deleteMany({ where: { tenantId: w.T1 } });
        expect(await issueErpSalesInvoice(clerk, waiting)).toMatchObject({ status: 'ISSUED' });
    });
});

describe('the number of a document', () => {
    test('ERP is named the issuer only from its cutover, and counts on from what the former system reached', async () => {
        const bookId = await book({ clerk, owner }, 'NUMBERS');
        expect(await refusalOf(route(owner, bookId))).toEqual({ status: 409, reason: 'ERP_ROUTE_NEEDS_CUTOVER' });
        await openErpAreas(prisma, { tenantId: w.T1, bookId, ownerUserId: w.user.owner, controllerUserId: w.user.controller });
        await route(owner, bookId);
        const next = async () => (await issueErpSalesInvoice(clerk, await sale(clerk, bookId))).documentNumber;
        const floor = (floorNumber: number, floorCause: 'CUTOVER' | 'RESTORE') => prisma.erpNumberFloor.create({ data: { tenantId: w.T1, bookId, floorNumber, floorCause, causeId: randomUUID() } });
        expect(await next()).toBe('0000000041');
        await floor(500, 'CUTOVER');
        await floor(120, 'RESTORE');
        expect(await next()).toBe('0000000501');
        expect(await next()).toBe('0000000502');
        // A company that already numbers in ten digits.
        await floor(9_999_999_997, 'RESTORE');
        expect([await next(), await next()]).toEqual(['9999999998', '9999999999']);
        expect(await refusalOf(next())).toEqual({ status: 409, reason: 'ERP_SERIES_EXHAUSTED' });
        expect((await prisma.erpSalesDocument.findFirstOrThrow({ where: { bookId }, orderBy: { number: 'desc' } })).number).toBe(9_999_999_999);
    });
});

describe('a rehearsal', () => {
    test('it issues with its own numbers and its own mark, and answers no request of a live CRM', async () => {
        await prisma.erpRehearsalWorkspace.create({ data: { tenantId: w.T2, markedByUserId: w.user.owner2 } });
        await prisma.tenantMembership.create({ data: { tenantId: w.T2, userId: w.user.clerk, role: 'EDITOR' } });
        const people = { clerk: await w.ctxOf(w.T2, 'clerk'), owner: await w.ctxOf(w.T2, 'owner2') };
        const bookId = await book(people, 'TRIAL');
        await route(people.owner, bookId);
        const customerId = (await createErpCustomer(people.clerk, { legalName: 'Buyer OOD', countryCode: 'BG' })).id;
        await addErpTaxRegistration(people.clerk, { customerId }, { registrationKind: 'VAT', countryCode: 'BG', registrationNumber: '987654321', validFrom: '2026-01-01' });

        const doc = await issueErpSalesInvoice(people.clerk, await sale(people.clerk, bookId, customerId));
        expect(doc.documentNumber).toBe('TEST000041');
        const { text } = await renderErpSalesDocument(people.clerk, doc.id);
        expect(text.split('\n').filter((l) => l === REHEARSAL_MARK)).toHaveLength(2);

        const asked = sale(people.clerk, bookId, customerId, { sourceKind: 'CRM_INVOICE_REQUEST', contractVersion: 'crm-invoice-request/1' });
        expect(await refusalOf(asked)).toEqual({ status: 409, reason: 'ERP_REHEARSAL_WORKSPACE' });
        expect(await prisma.erpRoutedSource.count({ where: { tenantId: w.T2, sourceKind: 'CRM_INVOICE_REQUEST' } })).toBe(0);
    });
});
