/**
 * P16.3a — POSTING ISSUED DOCUMENTS AND APPROVED BILLS (Inflect Business),
 * against the real database with row-level security live.
 *
 * What the part carries: an issued invoice posts its receivable, revenue and
 * output tax through P15 once, however often or from whichever session it is
 * asked; a recognition on another day is its own journal, accrued or
 * deferred; a credit note posts its mirror in a later period; a posted
 * document is never voided; an approved supplier bill posts its expense,
 * recoverable tax and one payable, even after two imports of the bill; the
 * posting brake stops new journals; the named accounts must play their
 * parts; another workspace, a workspace without ERP and a non-person reach
 * nothing; the control accounts reconcile to their open items.
 */
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import type { RequestContext } from '@/app-layer/types';
import { createErpBook, decideErpAccountingPolicy, draftErpAccountingPolicy, openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { bindErpSource, createErpIssuerRoute } from '@/app-layer/usecases/erp/routing';
import { addErpTaxRegistration, createErpCustomer, createErpSupplier } from '@/app-layer/usecases/erp/master-records';
import { issueErpSalesInvoice, issueErpSalesNote, voidErpSalesDocument } from '@/app-layer/usecases/erp/sales-documents';
import { approveErpSupplierBill, captureErpSupplierBill } from '@/app-layer/usecases/erp/supplier-bills';
import { postErpSalesDocument, postErpSupplierBill } from '@/app-layer/usecases/erp/document-posting';
import { getErpSubledgerReconciliation } from '@/app-layer/usecases/erp/ledger-reports';
import { openErpAreas } from '../helpers/erp-cutover-fixture';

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
const w = ledgerWorld(prisma, 'erpdp');

let seq = 0;
const cmd = () => `post-${randomUUID().slice(0, 8)}-${++seq}`;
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
    const book = await createErpBook(clerk, { code: 'POST', entityLabel: 'Synthetic Ltd', taxpayerId: '123456781', openingPeriod: '2026-01' });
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
});

describe('posting sales documents', () => {
    test('release gate: four units at €100 with €80 VAT post €480 receivable, €400 revenue and €80 output tax, once', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const doc = await invoice(clerk);
        expect(doc).toMatchObject({ netMinor: 40000, vatMinor: 8000, grossMinor: 48000, version: 1 });
        const posted = await postErpSalesDocument(clerk, doc.id, { ...SALES, expectedVersion: 1 });
        expect(posted.replayed).toBe(false);
        expect(posted.journals).toHaveLength(1);
        const [billing] = posted.journals;
        expect(billing).toMatchObject({ effectType: 'BILLING', status: 'POSTED', entryDate: '2026-02-10' });
        expect(await sumsOf(billing.journalId)).toEqual({ '411': 48000, '703': -40000, '4532': -8000 });
        expect(posted.document).toMatchObject({ journalId: billing.journalId, version: 2 });
        const items = await prisma.erpOpenItem.findMany({ where: { journalId: billing.journalId } });
        expect(items).toHaveLength(1);
        expect(items[0]).toMatchObject({ customerId, signedMinor: 48000, documentRef: doc.documentNumber });

        // A retry from another session answers with the same journal; nothing is added.
        const owner = await w.ctxOf(w.T1, 'owner');
        const again = await postErpSalesDocument(owner, doc.id, { ...SALES, expectedVersion: 1 });
        expect(again).toMatchObject({ replayed: true, journals: [{ journalId: billing.journalId, replayed: true }] });
        expect(await prisma.erpSourceEvent.count({ where: { tenantId: w.T1, sourceId: doc.id } })).toBe(1);
        // Other accounts for the same document are refused, never a second journal.
        expect(await reasonOf(postErpSalesDocument(clerk, doc.id, { ...SALES, revenueAccount: '499', expectedVersion: 2 }))).toBe('ERP_SOURCE_PAYLOAD_CHANGED');
        // A posted document is corrected by a note, never voided.
        expect(await reasonOf(voidErpSalesDocument(clerk, doc.id, { expectedVersion: 2, voidCode: 'ISSUED_IN_ERROR' }))).toBe('ERP_SALES_CORRECT_BY_NOTE');
    });

    test('a recognition on another day is its own journal: accrued before billing, deferred after it', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const accrued = await invoice(clerk);
        const a = await postErpSalesDocument(clerk, accrued.id, { ...SALES, accrualAccount: '499', recognitionDay: '2026-01-31', expectedVersion: 1 });
        expect(a.journals.map((j) => [j.effectType, j.entryDate])).toEqual([['RECOGNITION', '2026-01-31'], ['BILLING', '2026-02-10']]);
        expect(await sumsOf(a.journals[0].journalId)).toEqual({ '499': 40000, '703': -40000 });
        expect(await sumsOf(a.journals[1].journalId)).toEqual({ '411': 48000, '499': -40000, '4532': -8000 });
        expect(a.document.journalId).toBe(a.journals[1].journalId);

        const deferred = await invoice(clerk);
        const d = await postErpSalesDocument(clerk, deferred.id, { ...SALES, accrualAccount: '499', recognitionDay: '2026-03-15', expectedVersion: 1 });
        expect(d.journals.map((j) => [j.effectType, j.entryDate])).toEqual([['BILLING', '2026-02-10'], ['RECOGNITION', '2026-03-15']]);
        expect(await sumsOf(d.journals[0].journalId)).toEqual({ '411': 48000, '499': -40000, '4532': -8000 });

        const plain = await invoice(clerk);
        expect(await reasonOf(postErpSalesDocument(clerk, plain.id, { ...SALES, recognitionDay: '2026-03-15', expectedVersion: 1 }))).toBe('ERP_POSTING_ACCRUAL_ACCOUNT_MISSING');
        expect(await reasonOf(postErpSalesDocument(clerk, plain.id, { ...SALES, vatAccount: null, expectedVersion: 1 }))).toBe('ERP_POSTING_VAT_ACCOUNT_MISSING');
        expect(await reasonOf(postErpSalesDocument(clerk, plain.id, { ...SALES, accrualAccount: '703', recognitionDay: '2026-03-15', expectedVersion: 1 }))).toBe('ERP_FIELD_INVALID');
        // Each named account must play its part.
        expect(await reasonOf(postErpSalesDocument(clerk, plain.id, { ...SALES, receivableAccount: '703', expectedVersion: 1 }))).toBe('ERP_POSTING_ACCOUNT_ROLE');
        expect(await reasonOf(postErpSalesDocument(clerk, plain.id, { ...SALES, revenueAccount: '4532', expectedVersion: 1 }))).toBe('ERP_POSTING_ACCOUNT_ROLE');
        expect(await reasonOf(postErpSalesDocument(clerk, plain.id, { ...SALES, vatAccount: '401', expectedVersion: 1 }))).toBe('ERP_POSTING_ACCOUNT_ROLE');
        expect(await reasonOf(postErpSalesDocument(clerk, plain.id, { ...SALES, revenueAccount: '709', expectedVersion: 1 }))).toBe('ERP_ACCOUNT_UNKNOWN');
        expect(await reasonOf(postErpSalesDocument(clerk, plain.id, { ...SALES, expectedVersion: 7 }))).toBe('ERP_STALE_VERSION');
        // Nothing was written for the refused requests.
        expect(await prisma.erpSourceEvent.count({ where: { tenantId: w.T1, sourceId: plain.id } })).toBe(0);
    });

    test('a credit note in a later period posts the mirror; a voided document and the brake post nothing', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const doc = await invoice(clerk);
        await postErpSalesDocument(clerk, doc.id, { ...SALES, expectedVersion: 1 });
        const note = await issueErpSalesNote(clerk, doc.id, {
            commandId: cmd(), kind: 'CREDIT_NOTE', lines: [{ label: 'Unit 1', netMinor: 10000, vatRateBp: 2000 }], noteReason: 'RETURN',
            taxPointDay: '2026-03-05', issueDay: '2026-03-05', paymentChannel: 'BANK_TRANSFER',
        });
        const posted = await postErpSalesDocument(clerk, note.id, { ...SALES, expectedVersion: note.version });
        expect(posted.journals[0].entryDate).toBe('2026-03-05');
        expect(await sumsOf(posted.journals[0].journalId)).toEqual({ '411': -12000, '703': 10000, '4532': 2000 });
        expect((await prisma.erpOpenItem.findFirstOrThrow({ where: { journalId: posted.journals[0].journalId } })).signedMinor).toBe(-12000);

        const voided = await invoice(clerk);
        await voidErpSalesDocument(clerk, voided.id, { expectedVersion: 1, voidCode: 'ISSUED_IN_ERROR' });
        expect(await reasonOf(postErpSalesDocument(clerk, voided.id, { ...SALES, expectedVersion: 2 }))).toBe('ERP_SALES_DOCUMENT_STATE');

        const paused = await invoice(clerk);
        mockPostingActive = false;
        expect(await reasonOf(postErpSalesDocument(clerk, paused.id, { ...SALES, expectedVersion: 1 }))).toBe('ERP_POSTING_PAUSED');
        expect(await prisma.erpSourceEvent.count({ where: { tenantId: w.T1, sourceId: paused.id } })).toBe(0);
        mockPostingActive = true;
        expect((await postErpSalesDocument(clerk, paused.id, { ...SALES, expectedVersion: 1 })).replayed).toBe(false);
    });

    test('a posting interrupted before the stamp is completed by asking again', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const doc = await invoice(clerk);
        const first = await postErpSalesDocument(clerk, doc.id, { ...SALES, expectedVersion: 1 });
        // Simulate the stamp lost: the journal exists and the document does not name it.
        await prisma.$executeRawUnsafe('ALTER TABLE "ErpSalesDocument" DISABLE TRIGGER erp_sales_document_guard');
        try {
            await prisma.erpSalesDocument.update({ where: { id: doc.id }, data: { journalId: null, version: 1 } });
        } finally {
            await prisma.$executeRawUnsafe('ALTER TABLE "ErpSalesDocument" ENABLE TRIGGER erp_sales_document_guard');
        }
        // The void still sees the posting, and asking again stamps the same journal.
        expect(await reasonOf(voidErpSalesDocument(clerk, doc.id, { expectedVersion: 1, voidCode: 'ISSUED_IN_ERROR' }))).toBe('ERP_SALES_CORRECT_BY_NOTE');
        const again = await postErpSalesDocument(clerk, doc.id, { ...SALES, expectedVersion: 1 });
        expect(again).toMatchObject({ replayed: false, document: { journalId: first.journals[0].journalId, version: 2 } });
        expect(await prisma.erpJournal.count({ where: { tenantId: w.T1, source: { is: { sourceId: doc.id } } } })).toBe(1);
    });
});

describe('posting supplier bills', () => {
    test('one supplier bill imported twice yields one payable', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const bill = await approvedBill('0000007001');
        // The same file again is the same bill.
        const again = await captureErpSupplierBill(clerk, { bookId, supplierId, commandId: cmd(), mimeType: 'text/plain', bytes: billText('0000007001') });
        expect(again.bill.id).toBe(bill.id);
        const posted = await postErpSupplierBill(clerk, bill.id, { expectedVersion: bill.version, payableAccount: '401', vatAccount: '4531' });
        expect(await sumsOf(posted.journals[0].journalId)).toEqual({ '602': 10000, '4531': 2000, '401': -12000 });
        expect(posted.bill).toMatchObject({ journalId: posted.journals[0].journalId, version: bill.version + 1 });
        const owner = await w.ctxOf(w.T1, 'owner');
        expect((await postErpSupplierBill(owner, bill.id, { expectedVersion: bill.version, payableAccount: '401', vatAccount: '4531' })).replayed).toBe(true);
        const payables = await prisma.erpOpenItem.findMany({ where: { tenantId: w.T1, supplierId, documentRef: '0000007001' } });
        expect(payables).toHaveLength(1);
        expect(payables[0].signedMinor).toBe(-12000);

        const unrecovered = await approvedBill('0000007002');
        const u = await postErpSupplierBill(clerk, unrecovered.id, { expectedVersion: unrecovered.version, payableAccount: '401', vatRecoverable: false });
        expect(await sumsOf(u.journals[0].journalId)).toEqual({ '602': 12000, '401': -12000 });
        const missing = await approvedBill('0000007003');
        expect(await reasonOf(postErpSupplierBill(clerk, missing.id, { expectedVersion: missing.version, payableAccount: '401' }))).toBe('ERP_POSTING_VAT_ACCOUNT_MISSING');
        expect(await reasonOf(postErpSupplierBill(clerk, missing.id, { expectedVersion: missing.version, payableAccount: '411', vatAccount: '4531' }))).toBe('ERP_POSTING_ACCOUNT_ROLE');
        const captured = await captureErpSupplierBill(clerk, { bookId, supplierId, commandId: cmd(), mimeType: 'text/plain', bytes: billText('0000007004') });
        expect(await reasonOf(postErpSupplierBill(clerk, captured.bill.id, { expectedVersion: 1, payableAccount: '401', vatAccount: '4531' }))).toBe('ERP_BILL_STATE');
    });

    test('the control accounts reconcile to their open items; outsiders and non-people reach nothing', async () => {
        const reader = await w.ctxOf(w.T1, 'reader');
        const rec = await getErpSubledgerReconciliation(reader, bookId);
        const systems = new Set(rec.rows.map((r) => r.sourceSystem));
        expect(systems.has('ERP_SALES')).toBe(true);
        expect(systems.has('ERP_BILLS')).toBe(true);
        expect(rec.agrees).toBe(true);

        const clerk = await w.ctxOf(w.T1, 'clerk');
        const doc = await invoice(clerk);
        const body = { ...SALES, expectedVersion: 1 };
        expect(await reasonOf(postErpSalesDocument(reader, doc.id, body))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
        expect(await reasonOf(postErpSalesDocument({ ...clerk, apiKeyId: 'key-1' } as RequestContext, doc.id, body))).toBe('ERP_PERSON_REQUIRED');
        expect(await reasonOf(postErpSalesDocument({ ...clerk, actorType: 'JOB' } as RequestContext, doc.id, body))).toBe('ERP_PERSON_REQUIRED');
        const other = await w.ctxOf(w.T2, 'owner2');
        expect(await reasonOf(postErpSalesDocument(other, doc.id, body))).toBe('status-404');
        const off = await w.ctxOf(w.T3, 'owner3');
        expect(await reasonOf(postErpSalesDocument(off, doc.id, body))).toMatch(/MODULE_NOT_GRANTED|MODULE_NOT_HELD/);
        const bill = await approvedBill('0000007005');
        expect(await reasonOf(postErpSupplierBill({ ...clerk, apiKeyId: 'key-1' } as RequestContext, bill.id, { expectedVersion: bill.version, payableAccount: '401', vatAccount: '4531' }))).toBe('ERP_PERSON_REQUIRED');
        expect(await reasonOf(postErpSupplierBill(other, bill.id, { expectedVersion: bill.version, payableAccount: '401', vatAccount: '4531' }))).toBe('status-404');
        expect(await prisma.erpSourceEvent.count({ where: { tenantId: w.T1, sourceId: { in: [doc.id, bill.id] } } })).toBe(0);
    });
});
