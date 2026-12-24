/**
 * P16.3b — KEEPING OPEN ITEMS (Inflect Business), against the real database
 * with row-level security live.
 *
 * What the part carries: a posted invoice and a credit note are matched in
 * part and in full, never beyond either item, also when two people match at
 * once; a match is replayed, never repeated, and reversed once, which opens
 * both items again; aging buckets what is owed by due day per counterparty
 * and currency, with disputed amounts apart and unapplied credit in its own
 * column; a statement carries what was owed before, the window's items and
 * matches, and what is owed at the end; a dispute holds back reminders until
 * it is resolved; reminders go once per item and stage to the test sink
 * only, and a delivery interrupted is completed by the next run; payables get
 * none; the database refuses what the usecases refuse; another workspace, a
 * workspace without ERP and a non-person reach nothing.
 */
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import { createErpBook, decideErpAccountingPolicy, draftErpAccountingPolicy, openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { bindErpSource, createErpIssuerRoute } from '@/app-layer/usecases/erp/routing';
import { addErpTaxRegistration, createErpCustomer, createErpSupplier } from '@/app-layer/usecases/erp/master-records';
import { issueErpSalesInvoice, issueErpSalesNote } from '@/app-layer/usecases/erp/sales-documents';
import { approveErpSupplierBill, captureErpSupplierBill } from '@/app-layer/usecases/erp/supplier-bills';
import { postErpSalesDocument, postErpSupplierBill } from '@/app-layer/usecases/erp/document-posting';
import {
    allocateErpOpenItems, getErpAging, getErpStatement, listErpOpenItems, raiseErpOpenItemDispute, resolveErpOpenItemDispute,
    reverseErpAllocation, runErpDueReminders,
} from '@/app-layer/usecases/erp/open-items';
import { clearTestSink, testSinkMessages } from '@/lib/erp/reminder-sink';
import { openErpAreas } from '../helpers/erp-cutover-fixture';

let mockSinkDown = false;
jest.mock('@/lib/erp/reminder-sink', () => {
    const actual = jest.requireActual('@/lib/erp/reminder-sink');
    return {
        ...actual,
        deliverToTestSink: (m: Parameters<typeof actual.deliverToTestSink>[0]) => {
            if (mockSinkDown) {
                mockSinkDown = false;
                throw new Error('the sink is down');
            }
            return actual.deliverToTestSink(m);
        },
    };
});

jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { ...actual, scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }) };
});

let mockPostingActive = true;
jest.mock('@/lib/erp/posting-brake', () => ({
    get ERP_POSTING_ACTIVE() {
        return mockPostingActive;
    },
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erpoi');

let seq = 0;
const cmd = () => `oi-${randomUUID().slice(0, 8)}-${++seq}`;
let bookId = '';
let customerId = '';
let supplierId = '';

const SALES = { receivableAccount: '411', revenueAccount: '703', vatAccount: '4532' };
// Four units at €100 net with an illustrative €80 VAT.
const FOUR_UNITS = [1, 2, 3, 4].map((n) => ({ label: `Unit ${n}`, netMinor: 10000, vatRateBp: 2000 }));

async function invoice(clerk: RequestContext, day = '2026-02-10', lines = FOUR_UNITS) {
    const s = await bindErpSource(clerk, {
        bookId, eventId: `evt-${randomUUID()}`, sourceKind: 'NATIVE_ORDER', sourceRef: `SO-${++seq}`, sourceRevision: 1,
        contractVersion: 'erp-source/1', documentDay: day, currency: 'EUR', lines,
    });
    return issueErpSalesInvoice(clerk, { commandId: cmd(), routedSourceId: s.id, lines, customerId, issueDay: day, dueDay: '2026-04-30', paymentChannel: 'BANK_TRANSFER' });
}

/** Signed sums of a journal's lines, by account code. */
async function sumsOf(journalId: string): Promise<Record<string, number>> {
    const lines = await prisma.erpJournalLine.findMany({ where: { journalId }, select: { debitMinor: true, creditMinor: true, account: { select: { code: true } } } });
    const out: Record<string, number> = {};
    for (const l of lines) out[l.account.code] = (out[l.account.code] ?? 0) + l.debitMinor - l.creditMinor;
    return out;
}

function billText(number: string, extra = ''): Uint8Array {
    return Buffer.from([
        'SUPPLIER_VAT: BG123456789 @9800', `NUMBER: ${number} @9900`, 'DATE: 2026-02-10 @9700', 'DUE: 2026-03-12 @9500',
        'CURRENCY: EUR @9900', 'TOTAL_NET: 100.00', 'TOTAL_VAT: 20.00', 'TOTAL: 120.00 @9600', 'LINE: 2000 100.00 @9400', extra,
    ].join('\n'), 'utf8');
}

async function approvedBill(number: string) {
    const clerk = await w.ctxOf(w.T1, 'clerk');
    const controller = await w.ctxOf(w.T1, 'controller');
    const captured = await captureErpSupplierBill(clerk, { bookId, supplierId, commandId: cmd(), mimeType: 'text/plain', bytes: billText(number) });
    return approveErpSupplierBill(controller, captured.bill.id, {
        expectedVersion: 1, billNumber: number, documentDay: '2026-02-10', dueDay: '2026-03-12', currency: 'EUR',
        lines: [{ vatRateBp: 2000, net: '100.00' }], total: '120.00', iban: null, expenseAccountCode: '602', acknowledgedFlags: [],
    });
}

beforeAll(async () => {
    await w.setUp();
    const clerk = await w.ctxOf(w.T1, 'clerk');
    const owner = await w.ctxOf(w.T1, 'owner');
    const book = await createErpBook(clerk, { code: 'OPEN', entityLabel: 'Synthetic Ltd', taxpayerId: '123456781', openingPeriod: '2026-01' });
    bookId = book.id;
    for (const p of ['2026-02', '2026-03']) await openErpFiscalPeriod(clerk, bookId, { periodCode: p });
    const draft = await draftErpAccountingPolicy(clerk, bookId, {
        effectiveFrom: '2026-01-01', vatStatus: 'REGISTERED', documentSeries: [{ documentKind: 'INVOICE', prefix: '', nextNumber: 1 }],
    });
    await decideErpAccountingPolicy(owner, draft.id, { decision: 'APPROVE', contentHash: draft.contentHash });
    await openErpAreas(prisma, { tenantId: w.T1, bookId, ownerUserId: w.user.owner, controllerUserId: w.user.controller });
    await createErpIssuerRoute(owner, bookId, { issuer: 'NATIVE_ERP', effectiveFrom: '2026-01-01' });
    const acct = (code: string, nature: 'DEBIT' | 'CREDIT', extra: Record<string, unknown> = {}) =>
        createErpAccount(clerk, bookId, { code, label: `Account ${code}`, nature, kind: 'POSTING', effectiveFrom: '2026-01-01', ...extra });
    await acct('411', 'DEBIT', { controlKind: 'RECEIVABLE' });
    await acct('703', 'CREDIT');
    await acct('4532', 'CREDIT', { controlKind: 'VAT' });
    await acct('4531', 'DEBIT', { controlKind: 'VAT' });
    await acct('499', 'CREDIT');
    await acct('401', 'CREDIT', { controlKind: 'PAYABLE' });
    await acct('602', 'DEBIT');
    customerId = (await createErpCustomer(clerk, { legalName: 'Buyer OOD', countryCode: 'BG' })).id;
    await addErpTaxRegistration(clerk, { customerId }, { registrationKind: 'VAT', countryCode: 'BG', registrationNumber: '987654321', validFrom: '2026-01-01' });
    supplierId = (await createErpSupplier(clerk, { legalName: 'Seller EOOD', countryCode: 'BG' })).id;
    await addErpTaxRegistration(clerk, { supplierId }, { registrationKind: 'VAT', countryCode: 'BG', registrationNumber: '123456789', validFrom: '2026-01-01' });
});

afterAll(async () => {
    const files = await prisma.erpSupplierBill.findMany({ where: { tenantId: { in: w.tenants } }, select: { fileRecordId: true } });
    await w.tearDown([
        (q) => prisma.erpDueReminder.deleteMany(q),
        (q) => prisma.erpOpenItemDispute.deleteMany(q),
        (q) => prisma.erpAllocation.deleteMany(q),
        (q) => prisma.erpOpenItem.deleteMany(q),
        (q) => prisma.erpSourceEvent.deleteMany(q),
        (q) => prisma.erpJournalLine.deleteMany(q),
        (q) => prisma.erpJournal.deleteMany(q),
        (q) => prisma.erpSupplierBill.deleteMany(q),
        () => prisma.fileRecord.deleteMany({ where: { id: { in: files.map((f) => f.fileRecordId) } } }),
        (q) => prisma.erpSalesDocument.deleteMany({ where: { ...q.where, relatesToDocumentId: { not: null } } }),
        (q) => prisma.erpSalesDocument.deleteMany(q),
        (q) => prisma.erpRoutedSource.deleteMany(q),
        (q) => prisma.erpIssuerRoute.deleteMany(q),
        (q) => prisma.erpAccount.deleteMany(q),
    ]);
    await prisma.$disconnect();
});

afterEach(() => {
    mockPostingActive = true;
    mockSinkDown = false;
});

const DUE = '2026-04-30';

/** An invoice of four units at €100 + €80 VAT, posted; its receivable item. */
async function postedInvoice(clerk: RequestContext) {
    const doc = await invoice(clerk);
    const posted = await postErpSalesDocument(clerk, doc.id, { ...SALES, expectedVersion: 1 });
    const item = await prisma.erpOpenItem.findFirstOrThrow({ where: { journalId: posted.journals[0].journalId } });
    return { doc, item };
}

/** A credit note for one unit (€120), posted in March; its credit item. */
async function postedCreditNote(clerk: RequestContext, invoiceId: string) {
    const note = await issueErpSalesNote(clerk, invoiceId, {
        commandId: cmd(), kind: 'CREDIT_NOTE', lines: [{ label: 'Unit 1', netMinor: 10000, vatRateBp: 2000 }], noteReason: 'RETURN',
        taxPointDay: '2026-03-05', issueDay: '2026-03-05', paymentChannel: 'BANK_TRANSFER',
    });
    const posted = await postErpSalesDocument(clerk, note.id, { ...SALES, expectedVersion: note.version });
    const item = await prisma.erpOpenItem.findFirstOrThrow({ where: { journalId: posted.journals[0].journalId } });
    return { note, item };
}

async function freshCustomer(clerk: RequestContext): Promise<string> {
    const id = (await createErpCustomer(clerk, { legalName: `Buyer ${++seq} OOD`, countryCode: 'BG' })).id;
    await addErpTaxRegistration(clerk, { customerId: id }, { registrationKind: 'VAT', countryCode: 'BG', registrationNumber: `9${String(10000000 + seq)}`, validFrom: '2026-01-01' });
    return id;
}

describe('allocations', () => {
    test('a credit note is matched in part and in full, never beyond, replayed once and reversed once', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        customerId = await freshCustomer(clerk);
        const { doc, item: inv } = await postedInvoice(clerk);
        const { item: cn } = await postedCreditNote(clerk, doc.id);
        expect(inv.signedMinor).toBe(48000);
        expect(cn.signedMinor).toBe(-12000);

        const c1 = cmd();
        const first = await allocateErpOpenItems(clerk, bookId, { debitItemId: inv.id, creditItemId: cn.id, amount: '50.00', allocationDay: '2026-03-05', commandId: c1 });
        expect(first).toMatchObject({ replayed: false, allocation: { amount: '50.00', currency: 'EUR', source: 'MANUAL', version: 1 } });
        const again = await allocateErpOpenItems(clerk, bookId, { debitItemId: inv.id, creditItemId: cn.id, amount: '50.00', allocationDay: '2026-03-05', commandId: c1 });
        expect(again).toMatchObject({ replayed: true, allocation: { id: first.allocation.id } });
        expect(await reasonOf(allocateErpOpenItems(clerk, bookId, { debitItemId: inv.id, creditItemId: cn.id, amount: '51.00', allocationDay: '2026-03-05', commandId: c1 }))).toBe('ERP_COMMAND_REUSED');
        expect(await reasonOf(allocateErpOpenItems(clerk, bookId, { debitItemId: inv.id, creditItemId: cn.id, amount: '70.01', allocationDay: '2026-03-05', commandId: cmd() }))).toBe('ERP_ALLOCATION_EXCEEDS');
        await allocateErpOpenItems(clerk, bookId, { debitItemId: inv.id, creditItemId: cn.id, amount: '70.00', allocationDay: '2026-03-06', commandId: cmd() });

        const listed = await listErpOpenItems(clerk, bookId, { counterparty: 'CUSTOMER', counterpartyId: customerId, asOfDay: '2026-03-31', includeSettled: true });
        const byId = Object.fromEntries(listed.items.map((i) => [i.id, i]));
        expect(byId[inv.id]).toMatchObject({ amount: '480.00', allocated: '120.00', owed: '360.00', settled: false, dueDay: DUE });
        expect(byId[cn.id]).toMatchObject({ amount: '-120.00', allocated: '120.00', owed: '0.00', settled: true, dueDay: null });
        // Before the matches' days, nothing is allocated.
        const before = await listErpOpenItems(clerk, bookId, { counterparty: 'CUSTOMER', counterpartyId: customerId, asOfDay: '2026-03-05' });
        expect(before.items.find((i) => i.id === inv.id)).toMatchObject({ allocated: '50.00', owed: '430.00' });

        // Reversal: once, with a closed code; both items open again.
        expect(await reasonOf(reverseErpAllocation(clerk, first.allocation.id, { expectedVersion: 2, reversalCode: 'WRONG_AMOUNT' }))).toBe('ERP_STALE_VERSION');
        const reversed = await reverseErpAllocation(clerk, first.allocation.id, { expectedVersion: 1, reversalCode: 'WRONG_AMOUNT' });
        expect(reversed.allocation).toMatchObject({ reversed: true, reversalCode: 'WRONG_AMOUNT', version: 2 });
        expect((await reverseErpAllocation(clerk, first.allocation.id, { expectedVersion: 1, reversalCode: 'WRONG_AMOUNT' })).allocation.version).toBe(2);
        expect(await reasonOf(reverseErpAllocation(clerk, first.allocation.id, { expectedVersion: 2, reversalCode: 'WRONG_ITEM' }))).toBe('ERP_ALLOCATION_REVERSED');
        const reopened = await listErpOpenItems(clerk, bookId, { counterparty: 'CUSTOMER', counterpartyId: customerId, asOfDay: '2026-03-31' });
        expect(Object.fromEntries(reopened.items.map((i) => [i.id, i.owed]))).toEqual({ [inv.id]: '410.00', [cn.id]: '-50.00' });
        // The reversed amount can be matched again.
        await allocateErpOpenItems(clerk, bookId, { debitItemId: inv.id, creditItemId: cn.id, amount: '50.00', allocationDay: '2026-03-07', commandId: cmd() });
    });

    test('two people matching the last of an item at once: one wins, the other is refused', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const controller = await w.ctxOf(w.T1, 'controller');
        customerId = await freshCustomer(clerk);
        const { doc, item: inv } = await postedInvoice(clerk);
        const { item: cn } = await postedCreditNote(clerk, doc.id);
        const race = await Promise.allSettled([clerk, controller].map((who) =>
            allocateErpOpenItems(who, bookId, { debitItemId: inv.id, creditItemId: cn.id, amount: '100.00', allocationDay: '2026-03-05', commandId: cmd() })));
        expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        const lost = race.find((r) => r.status === 'rejected') as PromiseRejectedResult;
        expect(await reasonOf(Promise.reject(lost.reason))).toBe('ERP_ALLOCATION_EXCEEDS');
        expect(await prisma.erpAllocation.count({ where: { creditItemId: cn.id, reversedAt: null } })).toBe(1);
    });

    test('items of another counterparty, of the same side, or another account are never matched', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        customerId = await freshCustomer(clerk);
        const { doc, item: inv } = await postedInvoice(clerk);
        const { item: cn } = await postedCreditNote(clerk, doc.id);
        customerId = await freshCustomer(clerk);
        const { item: otherInv } = await postedInvoice(clerk);
        const base = { amount: '10.00', allocationDay: '2026-03-05' };
        expect(await reasonOf(allocateErpOpenItems(clerk, bookId, { ...base, debitItemId: otherInv.id, creditItemId: cn.id, commandId: cmd() }))).toBe('ERP_ALLOCATION_INVALID');
        expect(await reasonOf(allocateErpOpenItems(clerk, bookId, { ...base, debitItemId: inv.id, creditItemId: otherInv.id, commandId: cmd() }))).toBe('ERP_ALLOCATION_INVALID');
        expect(await reasonOf(allocateErpOpenItems(clerk, bookId, { ...base, debitItemId: inv.id, creditItemId: cn.id, allocationDay: '2026-02-01', commandId: cmd() }))).toBe('ERP_ALLOCATION_INVALID');
        expect(await reasonOf(allocateErpOpenItems(clerk, bookId, { ...base, amount: '0', debitItemId: inv.id, creditItemId: cn.id, commandId: cmd() }))).toBe('ERP_FIELD_INVALID');
    });
});

describe('aging and statements', () => {
    test('aging buckets what is owed by due day, disputed apart, unapplied credit in its own column', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        customerId = await freshCustomer(clerk);
        const { doc, item: inv } = await postedInvoice(clerk);
        await postedCreditNote(clerk, doc.id);
        await raiseErpOpenItemDispute(clerk, inv.id, { amount: '100.00', disputeCode: 'QUALITY', commandId: cmd() });

        const notDue = await getErpAging(clerk, bookId, { counterparty: 'CUSTOMER', asOfDay: '2026-04-15' });
        const mine = (rows: typeof notDue.rows) => rows.find((r) => r.counterpartyId === customerId);
        expect(mine(notDue.rows)).toMatchObject({
            currency: 'EUR', disputed: '100.00', total: '360.00',
            buckets: { NOT_DUE: '380.00', DAYS_1_30: '0.00', UNAPPLIED_CREDIT: '-120.00' },
        });
        const late = await getErpAging(clerk, bookId, { counterparty: 'CUSTOMER', asOfDay: '2026-06-15' });
        expect(mine(late.rows)?.buckets).toMatchObject({ NOT_DUE: '0.00', DAYS_31_60: '380.00', UNAPPLIED_CREDIT: '-120.00' });
        const total = late.totals.find((t) => t.currency === 'EUR');
        expect(total?.totalMinor).toBe(late.rows.filter((r) => r.currency === 'EUR').reduce((s, r) => s + r.totalMinor, 0));
    });

    test('a statement carries the opening, the window, the matches and what is owed at the end', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        customerId = await freshCustomer(clerk);
        const { doc, item: inv } = await postedInvoice(clerk);
        const { item: cn } = await postedCreditNote(clerk, doc.id);
        await allocateErpOpenItems(clerk, bookId, { debitItemId: inv.id, creditItemId: cn.id, amount: '120.00', allocationDay: '2026-03-05', commandId: cmd() });

        const march = await getErpStatement(clerk, bookId, { counterparty: 'CUSTOMER', counterpartyId: customerId, fromDay: '2026-03-01', toDay: '2026-03-31' });
        expect(march.balances).toEqual([{ currency: 'EUR', opening: '480.00', movement: '-120.00', closingBalance: '360.00', owed: '360.00', disputed: '0.00' }]);
        expect(march.lines.map((l) => l.id)).toEqual([cn.id]);
        expect(march.allocations).toHaveLength(1);
        const feb = await getErpStatement(clerk, bookId, { counterparty: 'CUSTOMER', counterpartyId: customerId, fromDay: '2026-02-01', toDay: '2026-02-28' });
        expect(feb.balances[0]).toMatchObject({ opening: '0.00', movement: '480.00', owed: '480.00' });
        expect(feb.allocations).toHaveLength(0);

        // The supplier side: one bill, one payable owed to the supplier.
        const bill = await approvedBill(`00000${7100 + seq}`);
        await postErpSupplierBill(clerk, bill.id, { expectedVersion: bill.version, payableAccount: '401', vatAccount: '4531' });
        const payables = await getErpStatement(clerk, bookId, { counterparty: 'SUPPLIER', counterpartyId: supplierId, fromDay: '2026-02-01', toDay: '2026-03-31' });
        expect(payables.lines.some((l) => l.owed === '120.00' && l.dueDay === '2026-03-12')).toBe(true);
        expect(await reasonOf(getErpStatement(clerk, bookId, { counterparty: 'SUPPLIER', counterpartyId: supplierId, fromDay: '2026-03-31', toDay: '2026-03-01' }))).toBe('ERP_FIELD_INVALID');
    });
});

describe('disputes and due reminders', () => {
    test('reminders go once per item and stage to the test sink; a dispute holds them back; payables get none', async () => {
        clearTestSink();
        const clerk = await w.ctxOf(w.T1, 'clerk');
        customerId = await freshCustomer(clerk);
        const { item: inv } = await postedInvoice(clerk);
        const mineIn = () => testSinkMessages().filter((m) => m.customerId === customerId);

        const dispute = await raiseErpOpenItemDispute(clerk, inv.id, { amount: '480.00', disputeCode: 'NOT_DELIVERED', commandId: cmd() });
        expect(await reasonOf(raiseErpOpenItemDispute(clerk, inv.id, { amount: '10.00', disputeCode: 'PRICE', commandId: cmd() }))).toBe('ERP_DISPUTE_OPEN');
        await runErpDueReminders(clerk, bookId, { asOfDay: '2026-04-28' });
        expect(mineIn()).toHaveLength(0);
        expect(await reasonOf(resolveErpOpenItemDispute(clerk, dispute.dispute.id, { expectedVersion: 1, resolutionCode: 'REFUSED' }))).toBe('ERP_FIELD_INVALID');
        const resolved = await resolveErpOpenItemDispute(clerk, dispute.dispute.id, { expectedVersion: 1, resolutionCode: 'WITHDRAWN' });
        expect(resolved.dispute).toMatchObject({ status: 'RESOLVED', resolutionCode: 'WITHDRAWN', version: 2 });
        expect(await reasonOf(resolveErpOpenItemDispute(clerk, dispute.dispute.id, { expectedVersion: 2, resolutionCode: 'UPHELD' }))).toBe('ERP_DISPUTE_RESOLVED');

        const soon = await runErpDueReminders(clerk, bookId, { asOfDay: '2026-04-28' });
        expect(soon.channel).toBe('TEST_SINK');
        expect(mineIn().map((m) => [m.stage, m.outstandingMinor, m.dueDay])).toEqual([['DUE_SOON', 48000, DUE]]);
        await runErpDueReminders(clerk, bookId, { asOfDay: '2026-04-29' });
        expect(mineIn()).toHaveLength(1);

        // A delivery interrupted after the row was written is completed by the next run.
        mockSinkDown = true;
        await expect(runErpDueReminders(clerk, bookId, { asOfDay: '2026-05-02' })).rejects.toThrow(/sink is down/);
        expect(await prisma.erpDueReminder.count({ where: { openItemId: inv.id, deliveryStatus: 'QUEUED' } })).toBe(1);
        await runErpDueReminders(clerk, bookId, { asOfDay: '2026-05-03' });
        expect(mineIn().map((m) => m.stage)).toEqual(['DUE_SOON', 'OVERDUE']);
        expect(await prisma.erpDueReminder.count({ where: { openItemId: inv.id, deliveryStatus: 'SENT' } })).toBe(2);
        await runErpDueReminders(clerk, bookId, { asOfDay: '2026-06-15' });
        expect(mineIn().map((m) => m.stage)).toEqual(['DUE_SOON', 'OVERDUE', 'OVERDUE_30']);

        // No payable is reminded.
        expect(testSinkMessages().every((m) => m.customerId !== supplierId)).toBe(true);
        expect(await prisma.erpDueReminder.count({ where: { tenantId: w.T1, customerId: supplierId } })).toBe(0);
    });
});

describe('backstops and reach', () => {
    test('the database refuses what the usecases refuse', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        customerId = await freshCustomer(clerk);
        const { doc, item: inv } = await postedInvoice(clerk);
        const { item: cn } = await postedCreditNote(clerk, doc.id);
        const a = await allocateErpOpenItems(clerk, bookId, { debitItemId: inv.id, creditItemId: cn.id, amount: '100.00', allocationDay: '2026-03-05', commandId: cmd() });
        const raw = {
            tenantId: w.T1, bookId, debitItemId: inv.id, creditItemId: cn.id, accountId: inv.accountId, currency: 'EUR',
            allocationDay: new Date('2026-03-05'), allocationSource: 'MANUAL', commandHash: 'a'.repeat(64),
        };
        await expect(prisma.erpAllocation.create({ data: { ...raw, amountMinor: 2001, commandId: cmd() } })).rejects.toThrow(/ERP_ALLOCATION_EXCEEDS/);
        await expect(prisma.erpAllocation.update({ where: { id: a.allocation.id }, data: { amountMinor: 1 } })).rejects.toThrow(/ERP_ALLOCATION_FIXED/);
        await expect(prisma.erpAllocation.create({ data: { ...raw, amountMinor: 1, reversalCode: 'OTHER', commandId: cmd() } })).rejects.toThrow(/ErpAllocation_shape|ERP_ALLOCATION_FIXED/);
        const d = await raiseErpOpenItemDispute(clerk, inv.id, { amount: '1.00', disputeCode: 'OTHER', commandId: cmd() });
        await expect(prisma.erpOpenItemDispute.update({ where: { id: d.dispute.id }, data: { amountMinor: 2 } })).rejects.toThrow(/ERP_DISPUTE_FIXED/);
        await expect(prisma.erpDueReminder.create({
            data: { tenantId: w.T1, bookId, openItemId: cn.id, reminderStage: 'OVERDUE', dueDay: new Date(DUE), outstandingMinor: 1, currency: 'EUR', customerId, channel: 'TEST_SINK', asOfDay: new Date(DUE) },
        })).rejects.toThrow(/ERP_REMINDER_INVALID/);
        await expect(prisma.erpDueReminder.create({
            data: { tenantId: w.T1, bookId, openItemId: inv.id, reminderStage: 'OVERDUE', dueDay: new Date(DUE), outstandingMinor: 1, currency: 'EUR', customerId, channel: 'EMAIL', asOfDay: new Date(DUE) },
        })).rejects.toThrow(/ErpDueReminder_shape/);
        await expect(runInTenantContext(clerk, (db) => db.erpAllocation.deleteMany({ where: { id: a.allocation.id } }))).rejects.toThrow(/permission denied/);
        await expect(runInTenantContext(clerk, (db) => db.erpOpenItemDispute.deleteMany({ where: { id: d.dispute.id } }))).rejects.toThrow(/permission denied/);
    });

    test('another workspace, a workspace without ERP, a reader and a non-person reach nothing', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const reader = await w.ctxOf(w.T1, 'reader');
        customerId = await freshCustomer(clerk);
        const { doc, item: inv } = await postedInvoice(clerk);
        const { item: cn } = await postedCreditNote(clerk, doc.id);
        const body = { debitItemId: inv.id, creditItemId: cn.id, amount: '1.00', allocationDay: '2026-03-05' };
        expect(await reasonOf(allocateErpOpenItems(reader, bookId, { ...body, commandId: cmd() }))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
        expect(await reasonOf(allocateErpOpenItems({ ...clerk, apiKeyId: 'key-1' } as RequestContext, bookId, { ...body, commandId: cmd() }))).toBe('ERP_PERSON_REQUIRED');
        expect(await reasonOf(runErpDueReminders({ ...clerk, actorType: 'JOB' } as RequestContext, bookId, { asOfDay: DUE }))).toBe('ERP_PERSON_REQUIRED');
        expect((await getErpAging(reader, bookId, { counterparty: 'CUSTOMER', asOfDay: DUE })).rows.length).toBeGreaterThan(0);
        const other = await w.ctxOf(w.T2, 'owner2');
        expect(await reasonOf(allocateErpOpenItems(other, bookId, { ...body, commandId: cmd() }))).toBe('status-404');
        expect(await reasonOf(getErpAging(other, bookId, { counterparty: 'CUSTOMER' }))).toBe('status-404');
        expect(await reasonOf(raiseErpOpenItemDispute(other, inv.id, { amount: '1.00', disputeCode: 'OTHER', commandId: cmd() }))).toBe('status-404');
        const off = await w.ctxOf(w.T3, 'owner3');
        expect(await reasonOf(getErpAging(off, bookId, { counterparty: 'CUSTOMER' }))).toMatch(/MODULE_NOT_GRANTED|MODULE_NOT_HELD/);
        expect(await reasonOf(runErpDueReminders(off, bookId, { asOfDay: DUE }))).toMatch(/MODULE_NOT_GRANTED|MODULE_NOT_HELD/);
        expect(await prisma.erpAllocation.count({ where: { debitItemId: inv.id } })).toBe(0);
    });
});
