/**
 * WHAT ERP'S DOCUMENTS REFUSE, REPLAY AND RECORD (Inflect Business P16),
 * against the real database with row-level security live and the local
 * storage provider.
 *
 * The four P16 suites walk sales documents, supplier bills, their postings
 * and their open items through their lives. This suite holds the decisions
 * beside that path: which field a refused request names and that it writes
 * nothing, what a book without a policy, a series, a period or VAT refuses,
 * what a stopped brake holds, which of two people acting at the same moment
 * wins, and what a reminder says when the amount moved before it left.
 *
 * Two people at the same moment is made certain rather than likely: the lock
 * both need is held by a third session until both are waiting for it.
 */
import { createHash, randomUUID } from 'crypto';
import { PrismaClient, type Prisma } from '@prisma/client';
import { afterTheStoreChanged } from '../helpers/changed-store';
import { prismaTestClient } from '../helpers/db';
import { lockPeriodForTest } from '../helpers/erp-close';
import { ledgerWorld } from '../helpers/erp-ledger-fixture';
import type { RequestContext } from '@/app-layer/types';
import {
    createErpBook, decideErpAccountingPolicy, draftErpAccountingPolicy, openErpFiscalPeriod,
} from '@/app-layer/usecases/erp/books';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { addErpTaxRegistration, createErpCustomer, createErpSupplier, updateErpCustomer, updateErpSupplier } from '@/app-layer/usecases/erp/master-records';
import { bindErpSource, createErpIssuerRoute, reviewErpRoutedSource } from '@/app-layer/usecases/erp/routing';
import {
    getErpSalesDocument, issueErpSalesInvoice, issueErpSalesNote, listErpSalesDocuments, renderErpSalesDocument, voidErpSalesDocument,
    type ErpSalesInvoiceInput, type ErpSalesNoteInput,
} from '@/app-layer/usecases/erp/sales-documents';
import {
    approveErpSupplierBill, captureErpSupplierBill, getErpSupplierBill, listErpSupplierBills, readErpSupplierBillFile, rejectErpSupplierBill,
    type ErpSupplierBillApproveInput,
} from '@/app-layer/usecases/erp/supplier-bills';
import { postErpSalesDocument, postErpSupplierBill, type ErpBillPostingInput, type ErpSalesPostingInput } from '@/app-layer/usecases/erp/document-posting';
import {
    allocateErpOpenItems, getErpAging, getErpStatement, listErpOpenItems, raiseErpOpenItemDispute, resolveErpOpenItemDispute,
    reverseErpAllocation, runErpDueReminders, type ErpAllocationInput,
} from '@/app-layer/usecases/erp/open-items';
import { ERP_BILL_MAX_BYTES } from '@/lib/erp/bills';
import { clearTestSink, testSinkMessages } from '@/lib/erp/reminder-sink';
import { getStorageProvider } from '@/lib/storage';

const scan = { engine: 'test' };
jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { ...actual, scanBuffer: async () => ({ status: 'CLEAN', engine: scan.engine, durationMs: 1 }) };
});

// The brakes are leaf modules, so a pause is rehearsed without editing them.
const brakes = { issuance: true, intake: true };
jest.mock('@/lib/erp/issuance-brake', () => ({
    get ERP_ISSUANCE_ACTIVE() {
        return brakes.issuance;
    },
    ERP_FISCAL_RECEIPT_CHANNELS_ACTIVE: false,
}));
jest.mock('@/lib/erp/bill-intake-brake', () => ({
    get ERP_BILL_INTAKE_ACTIVE() {
        return brakes.intake;
    },
    ERP_EXTERNAL_OCR_ACTIVE: false,
}));

// The reminder channel fails on demand, as a mail server would mid-run.
const mockSink = { failNext: false };
jest.mock('@/lib/erp/reminder-sink', () => {
    const actual = jest.requireActual('@/lib/erp/reminder-sink');
    return {
        ...actual,
        deliverToTestSink: (m: Parameters<typeof actual.deliverToTestSink>[0]) => {
            if (mockSink.failNext) {
                mockSink.failNext = false;
                throw new Error('the sink is down');
            }
            return actual.deliverToTestSink(m);
        },
    };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erpdd');

/** A well-formed id no record holds. */
const UNKNOWN = 'no-such-record';
/** Longer than any record id. */
const MALFORMED = 'x'.repeat(65);
const SALES = { receivableAccount: '411', revenueAccount: '703', vatAccount: '4532' };
const BILLS = { payableAccount: '401', vatAccount: '4531' };
/** One unit at 100.00 net and 20.00 VAT. */
const UNIT = [{ label: 'Unit', netMinor: 10000, vatRateBp: 2000 }];
/** The same amount outside the scope of VAT. */
const UNTAXED = [{ label: 'Unit', netMinor: 10000, vatRateBp: 0 }];

let clerk: RequestContext;
let owner: RequestContext;
let controller: RequestContext;
let foreign: RequestContext;
let supplierId = '';
let seq = 0;
const cmd = () => `dd-${randomUUID().slice(0, 8)}-${++seq}`;

/** What a refused promise names: its reason (or status) and the field. */
async function refusalOf(p: Promise<unknown>): Promise<string> {
    try {
        await p;
    } catch (err) {
        const e = err as { status?: number; details?: { reason?: string; field?: string } };
        const reason = e.details?.reason ?? `status-${e.status ?? 'none'}`;
        return e.details?.field ? `${reason}:${e.details.field}` : reason;
    }
    return 'resolved';
}

/** The ERP audit actions written about a record, oldest first. */
async function audited(entityId: string): Promise<string[]> {
    const rows = await prisma.auditLog.findMany({
        where: { tenantId: w.T1, entityId, action: { startsWith: 'ERP_' } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { action: true },
    });
    return rows.map((r) => r.action);
}

/** Sessions of this database waiting for a lock somebody else holds. */
async function waiting(): Promise<number> {
    const [row] = await prisma.$queryRawUnsafe<Array<{ n: number }>>(
        `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    return row.n;
}

async function untilWaiting(n: number): Promise<void> {
    for (let i = 0; i < 400; i++) {
        if ((await waiting()) >= n) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`${n} session(s) never came to wait`);
}

/**
 * Hold what `take` locks in one session, start each act once the one before
 * it waits, then let go: the acts meet at the lock in the order given.
 */
async function meetAt(take: (tx: Prisma.TransactionClient) => Promise<unknown>, acts: ReadonlyArray<() => Promise<unknown>>): Promise<PromiseSettledResult<unknown>[]> {
    const started: Promise<PromiseSettledResult<unknown>[]>[] = [];
    await prisma.$transaction(async (tx) => {
        await take(tx);
        for (const [i, act] of acts.entries()) {
            started.push(Promise.allSettled([act()]));
            await untilWaiting(i + 1);
        }
    }, { timeout: 20_000 });
    return (await Promise.all(started)).map(([r]) => r);
}

const holdKey = (key: string) => (tx: Prisma.TransactionClient) => tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', key);

const resultOf = (r: PromiseSettledResult<unknown>) => refusalOf(r.status === 'fulfilled' ? Promise.resolve(r.value) : Promise.reject(r.reason));

interface Series {
    documentKind: string;
    prefix: string;
    nextNumber: number;
}

/** A book of its own, with a chart and, unless told otherwise, a policy. */
async function newBook(over: { from?: string; months?: string[]; vatStatus?: 'REGISTERED' | 'NOT_REGISTERED'; series?: Series[] | null } = {}): Promise<string> {
    const from = over.from ?? '2026-01';
    const day = `${from}-01`;
    const book = await createErpBook(clerk, { code: `D${++seq}`, entityLabel: 'Synthetic Ltd', taxpayerId: '123456781', openingPeriod: from });
    for (const periodCode of over.months ?? ['2026-02', '2026-03']) await openErpFiscalPeriod(clerk, book.id, { periodCode });
    if (over.series !== null) {
        const draft = await draftErpAccountingPolicy(clerk, book.id, {
            effectiveFrom: day, vatStatus: over.vatStatus ?? 'REGISTERED', documentSeries: over.series ?? [{ documentKind: 'INVOICE', prefix: '', nextNumber: 1 }],
        });
        await decideErpAccountingPolicy(owner, draft.id, { decision: 'APPROVE', contentHash: draft.contentHash });
    }
    await createErpIssuerRoute(owner, book.id, { issuer: 'NATIVE_ERP', effectiveFrom: day });
    const acct = (code: string, nature: 'DEBIT' | 'CREDIT', controlKind: 'NONE' | 'RECEIVABLE' | 'PAYABLE' | 'VAT' = 'NONE') =>
        createErpAccount(clerk, book.id, { code, label: `Account ${code}`, nature, kind: 'POSTING', effectiveFrom: day, controlKind });
    await acct('411', 'DEBIT', 'RECEIVABLE');
    await acct('703', 'CREDIT');
    await acct('4532', 'CREDIT', 'VAT');
    await acct('4531', 'DEBIT', 'VAT');
    await acct('401', 'CREDIT', 'PAYABLE');
    await acct('499', 'CREDIT');
    await acct('602', 'DEBIT');
    return book.id;
}

async function newCustomer(): Promise<string> {
    return (await createErpCustomer(clerk, { legalName: `Buyer ${++seq} OOD`, countryCode: 'BG' })).id;
}

/** The VAT number each supplier's documents carry: one registration is one party's. */
const vatOf = new Map<string, string>();

async function newSupplier(): Promise<string> {
    const id = (await createErpSupplier(clerk, { legalName: `Seller ${++seq} EOOD`, countryCode: 'BG' })).id;
    const registrationNumber = String(300000000 + seq);
    await addErpTaxRegistration(clerk, { supplierId: id }, { registrationKind: 'VAT', countryCode: 'BG', registrationNumber, validFrom: '2026-01-01' });
    vatOf.set(id, `BG${registrationNumber}`);
    return id;
}

async function bind(bookId: string, day = '2026-02-10', lines = UNIT) {
    return bindErpSource(clerk, {
        bookId, eventId: `evt-${randomUUID()}`, sourceKind: 'NATIVE_ORDER', sourceRef: `SO-${++seq}`, sourceRevision: 1,
        contractVersion: 'erp-source/1', documentDay: day, currency: day < '2026-01-01' ? 'BGN' : 'EUR', lines,
    });
}

const invoiceOf = (routedSourceId: string, customerId: string, over: Partial<ErpSalesInvoiceInput> = {}): ErpSalesInvoiceInput => ({
    commandId: cmd(), routedSourceId, lines: UNIT, customerId, issueDay: '2026-02-10', dueDay: '2026-04-30', paymentChannel: 'BANK_TRANSFER', ...over,
});

async function issued(bookId: string, customerId: string, over: Partial<ErpSalesInvoiceInput> & { day?: string } = {}) {
    const { day = '2026-02-10', ...rest } = over;
    const source = await bind(bookId, day, rest.lines ?? UNIT);
    return issueErpSalesInvoice(clerk, invoiceOf(source.id, customerId, { issueDay: day, ...rest }));
}

const noteOf = (over: Partial<ErpSalesNoteInput> = {}): ErpSalesNoteInput => ({
    commandId: cmd(), kind: 'CREDIT_NOTE', lines: UNIT, noteReason: 'RETURN', taxPointDay: '2026-03-05', issueDay: '2026-03-05', paymentChannel: 'BANK_TRANSFER', ...over,
});

/** An invoice posted, with the receivable item it opened. */
async function receivable(bookId: string, customerId: string, over: Partial<ErpSalesInvoiceInput> & { day?: string } = {}) {
    const doc = await issued(bookId, customerId, over);
    return { doc, itemId: await postedItem(doc.id, doc.version) };
}

async function postedItem(documentId: string, expectedVersion: number): Promise<string> {
    const posted = await postErpSalesDocument(clerk, documentId, { ...SALES, expectedVersion });
    const item = await prisma.erpOpenItem.findFirstOrThrow({
        where: { tenantId: w.T1, journalId: posted.journals[0].journalId }, orderBy: { id: 'asc' }, select: { id: true },
    });
    return item.id;
}

/** A credit note of part of an invoice, posted, with the credit item it opened. */
async function creditItem(invoiceId: string, netMinor: number): Promise<string> {
    const note = await issueErpSalesNote(clerk, invoiceId, noteOf({ lines: [{ label: 'Unit', netMinor, vatRateBp: 2000 }] }));
    return postedItem(note.id, note.version);
}

const match = (debitItemId: string, creditItemId: string, amount: string, over: Partial<ErpAllocationInput> = {}): ErpAllocationInput => ({
    debitItemId, creditItemId, amount, allocationDay: '2026-03-10', commandId: cmd(), ...over,
});

function billBytes(number: string, extra = '', forSupplier = supplierId): Uint8Array {
    return Buffer.from([
        `SUPPLIER_VAT: ${vatOf.get(forSupplier)} @9800`, `NUMBER: ${number} @9900`, 'DATE: 2026-02-10 @9700', 'DUE: 2026-03-12 @9500',
        'CURRENCY: EUR @9900', 'TOTAL_NET: 100.00', 'TOTAL_VAT: 20.00', 'TOTAL: 120.00 @9600', 'LINE: 2000 100.00 @9400', extra,
    ].join('\n'), 'utf8');
}

async function captured(bookId: string, number: string, over: { supplierId?: string; extra?: string } = {}) {
    const from = over.supplierId ?? supplierId;
    const r = await captureErpSupplierBill(clerk, {
        bookId, supplierId: from, commandId: cmd(), mimeType: 'text/plain', bytes: billBytes(number, over.extra, from),
    });
    return r.bill;
}

const approvalOf = (billNumber: string, over: Partial<ErpSupplierBillApproveInput> = {}): ErpSupplierBillApproveInput => ({
    expectedVersion: 1, billNumber, documentDay: '2026-02-10', dueDay: '2026-03-12', currency: 'EUR', lines: [{ vatRateBp: 2000, net: '100.00' }],
    total: '120.00', iban: null, expenseAccountCode: '602', acknowledgedFlags: [], ...over,
});

let bookId = '';
let customerId = '';

beforeAll(async () => {
    await w.setUp();
    clerk = await w.ctxOf(w.T1, 'clerk');
    owner = await w.ctxOf(w.T1, 'owner');
    controller = await w.ctxOf(w.T1, 'controller');
    foreign = await w.ctxOf(w.T2, 'owner2');
    bookId = await newBook();
    customerId = await newCustomer();
    supplierId = await newSupplier();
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
    scan.engine = 'test';
    brakes.issuance = true;
    brakes.intake = true;
    mockSink.failNext = false;
    clearTestSink();
});

describe('issuing an invoice', () => {
    test('a refused request names its field and takes no number', async () => {
        const source = await bind(bookId);
        const refused = (over: Partial<ErpSalesInvoiceInput>) => refusalOf(issueErpSalesInvoice(clerk, invoiceOf(source.id, customerId, over)));
        expect(await refused({ paymentChannel: 'BARTER' as never })).toBe('ERP_FIELD_INVALID:paymentChannel');
        expect(await refused({ outletRef: 'shop one' })).toBe('ERP_FIELD_INVALID:outletRef');
        expect(await refused({ issueDay: '2026-02-30' })).toBe('ERP_FIELD_INVALID:issueDay');
        expect(await refused({ dueDay: '2026-02-09' })).toBe('ERP_FIELD_INVALID:dueDay');
        expect(await refused({ dueDay: '2027-02-11' })).toBe('ERP_FIELD_INVALID:dueDay');
        expect(await refused({ crmAccountId: 'crm-account' })).toBe('ERP_FIELD_INVALID:crmAccountId');
        expect(await refused({ issueDay: '2026-02-16' })).toBe('ERP_SALES_ISSUE_DAY:issueDay');
        expect(await refused({ routedSourceId: MALFORMED })).toBe('status-404');
        expect(await refused({ routedSourceId: UNKNOWN })).toBe('status-404');
        expect(await refused({ customerId: MALFORMED })).toBe('status-404');
        expect(await refused({ customerId: UNKNOWN })).toBe('status-404');
        expect(await prisma.erpSalesDocument.count({ where: { tenantId: w.T1, routedSourceId: source.id } })).toBe(0);
        // The source is untouched by the refusals: it issues.
        expect((await issueErpSalesInvoice(clerk, invoiceOf(source.id, customerId))).status).toBe('ISSUED');
    });

    test('an archived customer is not invoiced, and a buyer without VAT is frozen under its company number', async () => {
        const id = await newCustomer();
        await addErpTaxRegistration(clerk, { customerId: id }, { registrationKind: 'COMPANY', countryCode: 'BG', registrationNumber: '200000001', validFrom: '2026-01-01' });
        const doc = await issued(bookId, id);
        expect(doc.buyer).toMatchObject({ vatNumber: null, companyNumber: '200000001' });

        await updateErpCustomer(clerk, id, { expectedVersion: 1, status: 'ARCHIVED' });
        const source = await bind(bookId);
        expect(await refusalOf(issueErpSalesInvoice(clerk, invoiceOf(source.id, id)))).toBe('ERP_CUSTOMER_INACTIVE');
        // What was issued keeps the buyer it froze.
        expect((await getErpSalesDocument(clerk, doc.id)).buyer).toEqual(doc.buyer);
    });

    test('a book without a policy or an invoice series issues nothing', async () => {
        const noPolicy = await newBook({ series: null });
        expect(await refusalOf(issued(noPolicy, customerId))).toBe('ERP_POLICY_MISSING');
        const noSeries = await newBook({ series: [{ documentKind: 'RECEIPT', prefix: '', nextNumber: 1 }] });
        expect(await refusalOf(issued(noSeries, customerId))).toBe('ERP_SERIES_MISSING');
        expect(await prisma.erpSalesDocument.count({ where: { tenantId: w.T1, bookId: { in: [noPolicy, noSeries] } } })).toBe(0);
    });

    test('a series with no ten-digit number left stops rather than printing a longer one', async () => {
        const id = await newBook({ series: [{ documentKind: 'INVOICE', prefix: 'ABCDEFGHI', nextNumber: 9 }] });
        expect((await issued(id, customerId)).documentNumber).toBe('ABCDEFGHI9');
        expect(await refusalOf(issued(id, customerId))).toBe('ERP_SERIES_EXHAUSTED');
        expect(await prisma.erpSalesDocument.count({ where: { tenantId: w.T1, bookId: id } })).toBe(1);
    });

    test('a book not registered for VAT charges none, on an invoice or a note', async () => {
        const id = await newBook({ vatStatus: 'NOT_REGISTERED' });
        expect(await refusalOf(issued(id, customerId))).toBe('ERP_SALES_VAT_NOT_REGISTERED:lines');
        const doc = await issued(id, customerId, { lines: UNTAXED });
        expect(doc).toMatchObject({ vatRegistered: false, vatMinor: 0, grossMinor: 10000 });
        expect(await refusalOf(issueErpSalesNote(clerk, doc.id, noteOf()))).toBe('ERP_SALES_VAT_NOT_REGISTERED:lines');
    });

    test('a document totals more than zero', async () => {
        const lines = [{ label: 'Unit', netMinor: 10000, vatRateBp: 2000 }, { label: 'Discount', netMinor: -10000, vatRateBp: 2000 }];
        expect(await refusalOf(issued(bookId, customerId, { lines }))).toBe('ERP_FIELD_INVALID:lines');
    });

    test('a source held for a closed period is issued only by a reviewer who confirms it, and then not into that period', async () => {
        const id = await newBook();
        const january = await openErpFiscalPeriod(clerk, id, { periodCode: '2026-01' });
        const early = await bind(id, '2026-01-20');
        await lockPeriodForTest(prisma, january.id, owner.userId);
        // Routed before the close: the period itself refuses.
        expect(await refusalOf(issueErpSalesInvoice(clerk, invoiceOf(early.id, customerId, { issueDay: '2026-01-20' })))).toBe('ERP_PERIOD_CLOSED');

        const late = await bind(id, '2026-01-21');
        expect(late).toMatchObject({ status: 'HELD_FOR_REVIEW', holdCode: 'LATE_PRIOR_PERIOD' });
        const lateInvoice = () => refusalOf(issueErpSalesInvoice(clerk, invoiceOf(late.id, customerId, { issueDay: '2026-01-21' })));
        expect(await lateInvoice()).toBe('ERP_SOURCE_NOT_ISSUABLE');
        await reviewErpRoutedSource(owner, late.id, { decision: 'CONFIRMED', expectedVersion: 1 });
        expect(await lateInvoice()).toBe('ERP_PERIOD_CLOSED');

        const voided = await bind(id, '2026-01-22');
        await reviewErpRoutedSource(owner, voided.id, { decision: 'VOIDED', expectedVersion: 1 });
        expect(await refusalOf(issueErpSalesInvoice(clerk, invoiceOf(voided.id, customerId, { issueDay: '2026-01-22' })))).toBe('ERP_SOURCE_NOT_ISSUABLE');
        expect(await prisma.erpSalesDocument.count({ where: { tenantId: w.T1, bookId: id } })).toBe(0);
    });

    test('an archived book issues no invoice and no note, and takes no bill', async () => {
        const id = await newBook();
        const doc = await issued(id, customerId);
        const source = await bind(id);
        await prisma.erpBook.update({ where: { id }, data: { status: 'ARCHIVED' } });
        expect(await refusalOf(issueErpSalesInvoice(clerk, invoiceOf(source.id, customerId)))).toBe('ERP_BOOK_ARCHIVED');
        expect(await refusalOf(issueErpSalesNote(clerk, doc.id, noteOf()))).toBe('ERP_BOOK_ARCHIVED');
        expect(await refusalOf(captured(id, `AR-${++seq}`))).toBe('ERP_BOOK_ARCHIVED');
        // What it issued stays readable.
        expect((await renderErpSalesDocument(clerk, doc.id)).documentNumber).toBe(doc.documentNumber);
    });
});

describe('notes, voids and reads', () => {
    test('a refused note names its field and writes nothing', async () => {
        const doc = await issued(bookId, customerId);
        const refused = (over: Partial<ErpSalesNoteInput>, id = doc.id) => refusalOf(issueErpSalesNote(clerk, id, noteOf(over)));
        expect(await refused({ kind: 'INVOICE' as never })).toBe('ERP_FIELD_INVALID:kind');
        expect(await refused({ noteReason: 'GOODWILL' as never })).toBe('ERP_FIELD_INVALID:noteReason');
        expect(await refused({ lines: [{ label: 'Unit', netMinor: -1, vatRateBp: 2000 }] })).toBe('ERP_FIELD_INVALID:lines');
        expect(await refused({ taxPointDay: '2026-3-5' })).toBe('ERP_FIELD_INVALID:taxPointDay');
        expect(await refused({ issueDay: 'today' })).toBe('ERP_FIELD_INVALID:issueDay');
        expect(await refused({ issueDay: '2026-03-11' })).toBe('ERP_SALES_ISSUE_DAY:issueDay');
        expect(await refused({ dueDay: '2026-04-05' })).toBe('ERP_FIELD_INVALID:dueDay');
        expect(await refused({ kind: 'DEBIT_NOTE' })).toBe('ERP_FIELD_INVALID:dueDay');
        expect(await refused({ taxPointDay: '2026-02-09', issueDay: '2026-02-09' })).toBe('ERP_FIELD_INVALID:taxPointDay');
        expect(await refused({ taxPointDay: '2026-04-05', issueDay: '2026-04-05' })).toBe('ERP_PERIOD_NOT_OPEN');
        expect(await refused({}, MALFORMED)).toBe('status-404');
        expect(await refused({}, UNKNOWN)).toBe('status-404');
        expect(await refusalOf(issueErpSalesNote(foreign, doc.id, noteOf()))).toBe('status-404');
        expect(await prisma.erpSalesDocument.count({ where: { tenantId: w.T1, relatesToDocumentId: doc.id } })).toBe(0);
    });

    test('a note sent twice is one note, also while issuance is paused; a new one waits', async () => {
        const doc = await issued(bookId, customerId);
        const input = noteOf({ kind: 'DEBIT_NOTE', dueDay: '2026-04-30', noteReason: 'PRICE_CHANGE' });
        const first = await issueErpSalesNote(clerk, doc.id, input);
        brakes.issuance = false;
        expect(await issueErpSalesNote(clerk, doc.id, input)).toMatchObject({ id: first.id, documentNumber: first.documentNumber, replayed: true });
        expect(await refusalOf(issueErpSalesNote(clerk, doc.id, { ...input, noteReason: 'DISCOUNT' }))).toBe('ERP_SALES_COMMAND_REUSED');
        expect(await refusalOf(issueErpSalesNote(clerk, doc.id, noteOf()))).toBe('ERP_ISSUANCE_PAUSED');
        expect(await prisma.erpSalesDocument.count({ where: { tenantId: w.T1, relatesToDocumentId: doc.id } })).toBe(1);
        expect(await audited(first.id)).toEqual(['ERP_SALES_DOCUMENT_ISSUED']);
    });

    test('a note is voided for a listed reason, not while issuance is paused, and keeps its number', async () => {
        const doc = await issued(bookId, customerId);
        const note = await issueErpSalesNote(clerk, doc.id, noteOf());
        const voiding = (input: { expectedVersion: number; voidCode: string }, id = note.id) => voidErpSalesDocument(clerk, id, input as { expectedVersion: number; voidCode: 'DUPLICATE' });
        expect(await refusalOf(voiding({ expectedVersion: 1, voidCode: 'CHANGED_MIND' }))).toBe('ERP_FIELD_INVALID:voidCode');
        expect(await refusalOf(voiding({ expectedVersion: 1, voidCode: 'DUPLICATE' }, MALFORMED))).toBe('status-404');
        brakes.issuance = false;
        expect(await refusalOf(voiding({ expectedVersion: 1, voidCode: 'DUPLICATE' }))).toBe('ERP_ISSUANCE_PAUSED');
        brakes.issuance = true;
        // The invoice has a live note, so it is not voided; the note is.
        expect(await refusalOf(voiding({ expectedVersion: 1, voidCode: 'DUPLICATE' }, doc.id))).toBe('ERP_SALES_CORRECT_BY_NOTE');
        expect(await voiding({ expectedVersion: 1, voidCode: 'DUPLICATE' })).toMatchObject({ status: 'VOIDED', documentNumber: note.documentNumber, version: 2, replayed: false });
        expect(await voiding({ expectedVersion: 1, voidCode: 'DUPLICATE' })).toMatchObject({ status: 'VOIDED', version: 2, replayed: true });
        expect(await refusalOf(voiding({ expectedVersion: 2, voidCode: 'NOT_DELIVERED' }))).toBe('ERP_SALES_DOCUMENT_STATE');
        expect(await audited(note.id)).toEqual(['ERP_SALES_DOCUMENT_ISSUED', 'ERP_SALES_DOCUMENT_VOIDED']);
    });

    test('the list filters by kind and status and pages without repeating a document', async () => {
        const id = await newBook();
        const a = await issued(id, customerId);
        const b = await issued(id, customerId);
        const note = await issueErpSalesNote(clerk, a.id, noteOf());
        await voidErpSalesDocument(clerk, b.id, { expectedVersion: 1, voidCode: 'DUPLICATE' });
        const ids = async (query: Parameters<typeof listErpSalesDocuments>[1]) => (await listErpSalesDocuments(clerk, { bookId: id, ...query })).items.map((d) => d.id);
        expect(await ids({ kind: 'CREDIT_NOTE' })).toEqual([note.id]);
        expect(await ids({ status: 'VOIDED' })).toEqual([b.id]);
        expect(await ids({ kind: 'INVOICE', status: 'ISSUED' })).toEqual([a.id]);

        const seen: string[] = [];
        let cursor: string | undefined;
        for (let page = 0; page < 3; page++) {
            const r = await listErpSalesDocuments(clerk, { bookId: id, limit: 1, cursor });
            seen.push(...r.items.map((d) => d.id));
            cursor = r.nextCursor ?? undefined;
            expect(r.nextCursor).toBe(page < 2 ? r.items[0].id : null);
        }
        expect(seen).toEqual([note.id, b.id, a.id]);
    });

    test('a document whose stored content was altered is not rendered', async () => {
        const doc = await issued(bookId, customerId);
        const note = await issueErpSalesNote(clerk, doc.id, noteOf());
        expect((await renderErpSalesDocument(clerk, note.id)).text).toContain(doc.documentNumber as string);
        await prisma.$transaction(async (tx) => {
            // Around every trigger, as a restored or hand-edited row would be.
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.erpSalesDocument.update({ where: { id: note.id }, data: { linesJson: [{ label: 'Other', netMinor: 10000, vatRateBp: 2000 }] } });
        });
        expect(await refusalOf(renderErpSalesDocument(clerk, note.id))).toBe('ERP_SALES_ARTIFACT_ALTERED');
        expect((await renderErpSalesDocument(clerk, doc.id)).sha256).toBe(doc.artifactSha256);
        expect(await refusalOf(renderErpSalesDocument(clerk, MALFORMED))).toBe('status-404');
    });
});

describe('capturing and deciding a supplier bill', () => {
    test('a capture for a book or supplier that is not there, or a supplier that is archived, keeps nothing', async () => {
        const archived = await newSupplier();
        await updateErpSupplier(clerk, archived, { expectedVersion: 1, status: 'ARCHIVED' });
        const bytes = billBytes(`NO-${++seq}`);
        const refused = (over: { bookId?: string; supplierId?: string }) =>
            refusalOf(captureErpSupplierBill(clerk, { bookId, supplierId, commandId: cmd(), mimeType: 'text/plain', bytes, ...over }));
        expect(await refused({ bookId: MALFORMED })).toBe('status-404');
        expect(await refused({ bookId: UNKNOWN })).toBe('status-404');
        expect(await refused({ supplierId: MALFORMED })).toBe('status-404');
        expect(await refused({ supplierId: UNKNOWN })).toBe('status-404');
        expect(await refused({ supplierId: archived })).toBe('ERP_SUPPLIER_INACTIVE');
        expect(await prisma.fileRecord.count({ where: { tenantId: w.T1, sha256: createHash('sha256').update(bytes).digest('hex') } })).toBe(0);
    });

    test('with scanning switched off the file says it was not scanned', async () => {
        scan.engine = 'disabled';
        const bill = await captured(bookId, `SK-${++seq}`);
        const file = await prisma.fileRecord.findFirstOrThrow({ where: { id: bill.fileRecordId, tenantId: w.T1 }, orderBy: { id: 'asc' }, select: { scanStatus: true } });
        expect(file.scanStatus).toBe('SKIPPED');
    });

    test('the same file sent by two people at once is one bill, and the second sending is kept as evidence', async () => {
        const bytes = billBytes(`TW-${++seq}`);
        const send = (ctx: RequestContext) => () => captureErpSupplierBill(ctx, { bookId, supplierId, commandId: cmd(), mimeType: 'text/plain', bytes });
        const [a, b] = await meetAt(holdKey(`erp-supplier-bills:${supplierId}`), [send(clerk), send(controller)]);
        const first = (a as PromiseFulfilledResult<Awaited<ReturnType<typeof captureErpSupplierBill>>>).value;
        const second = (b as PromiseFulfilledResult<Awaited<ReturnType<typeof captureErpSupplierBill>>>).value;
        expect(first).toMatchObject({ replayed: false, sameFile: false });
        expect(second).toMatchObject({ replayed: true, sameFile: true, bill: { id: first.bill.id, uploadedByUserId: clerk.userId } });
        expect(await audited(first.bill.id)).toEqual(['ERP_SUPPLIER_BILL_CAPTURED', 'ERP_SUPPLIER_BILL_SEEN_AGAIN']);
    });

    test('a command retried while the first is running answers as a replay and keeps one original', async () => {
        const commandId = cmd();
        const bytes = billBytes(`RT-${++seq}`);
        const dropped = jest.spyOn(getStorageProvider(), 'delete');
        const send = () => captureErpSupplierBill(clerk, { bookId, supplierId, commandId, mimeType: 'text/plain', bytes });
        const results = await meetAt(holdKey(`erp-supplier-bills:${supplierId}`), [send, send]);
        const [first, retry] = results.map((r) => (r as PromiseFulfilledResult<Awaited<ReturnType<typeof send>>>).value);
        expect(first).toMatchObject({ replayed: false, sameFile: false });
        expect(retry).toMatchObject({ replayed: true, sameFile: false, bill: { id: first.bill.id } });
        const kept = await prisma.erpSupplierBill.findUniqueOrThrow({ where: { id: first.bill.id }, select: { fileStorageKey: true } });
        expect(dropped.mock.calls).toHaveLength(1);
        expect(dropped.mock.calls[0][0]).not.toBe(kept.fileStorageKey);
        dropped.mockRestore();
    });

    test('one command id sent at once with two files makes one bill and refuses the other', async () => {
        const commandId = cmd();
        const send = (n: string) => () => captureErpSupplierBill(clerk, { bookId, supplierId, commandId, mimeType: 'text/plain', bytes: billBytes(n) });
        const results = await meetAt(holdKey(`erp-supplier-bills:${supplierId}`), [send(`CR-${++seq}`), send(`CR-${++seq}`)]);
        expect(await Promise.all(results.map(resultOf))).toEqual(['resolved', 'ERP_BILL_COMMAND_REUSED']);
        expect(await prisma.erpSupplierBill.count({ where: { tenantId: w.T1, commandId } })).toBe(1);
    });

    test('a refused approval names its field and leaves the bill captured', async () => {
        const number = `AP-${++seq}`;
        const bill = await captured(bookId, number);
        const refused = (over: Record<string, unknown>, id = bill.id) => refusalOf(approveErpSupplierBill(controller, id, { ...approvalOf(number), ...over } as ErpSupplierBillApproveInput));
        expect(await refused({ billNumber: 7 })).toBe('ERP_FIELD_INVALID:billNumber');
        expect(await refused({ billNumber: '9'.repeat(41) })).toBe('ERP_FIELD_INVALID:billNumber');
        expect(await refused({ documentDay: '2026-02-31' })).toBe('ERP_FIELD_INVALID:documentDay');
        expect(await refused({ dueDay: '2026-02-09' })).toBe('ERP_FIELD_INVALID:dueDay');
        expect(await refused({ currency: 'eur' })).toBe('ERP_FIELD_INVALID:currency');
        expect(await refused({ currency: 978 })).toBe('ERP_FIELD_INVALID:currency');
        expect(await refused({ lines: [] })).toBe('ERP_FIELD_INVALID:lines');
        expect(await refused({ lines: 'all' })).toBe('ERP_FIELD_INVALID:lines');
        expect(await refused({ lines: [{ vatRateBp: 2000, net: 100 }] })).toBe('ERP_FIELD_INVALID:lines');
        expect(await refused({ lines: [{ vatRateBp: 1900, net: '100.00' }] })).toBe('ERP_FIELD_INVALID:lines');
        expect(await refused({ total: 120 })).toBe('ERP_FIELD_INVALID:total');
        expect(await refused({ total: '0' })).toBe('ERP_FIELD_INVALID:total');
        expect(await refused({ total: '119.99' })).toBe('ERP_BILL_TOTALS_MISMATCH:total');
        expect(await refused({ iban: 42 })).toBe('ERP_BILL_IBAN_INVALID:iban');
        expect(await refused({ expenseAccountCode: 'rent' })).toBe('ERP_FIELD_INVALID:expenseAccountCode');
        expect(await refused({ acknowledgedFlags: ['LOOKS_FINE'] })).toBe('ERP_FIELD_INVALID:acknowledgedFlags');
        expect(await refused({ acknowledgedFlags: null })).toBe('ERP_FIELD_INVALID:acknowledgedFlags');
        expect(await refused({}, MALFORMED)).toBe('status-404');
        expect(await refused({}, UNKNOWN)).toBe('status-404');
        expect(await getErpSupplierBill(clerk, bill.id)).toMatchObject({ status: 'CAPTURED', version: 1, grossMinor: null });
        expect(await audited(bill.id)).toEqual(['ERP_SUPPLIER_BILL_CAPTURED']);
    });

    test('a bill is decided once, for a listed reason, and not while intake is paused', async () => {
        const number = `RJ-${++seq}`;
        const bill = await captured(bookId, number);
        const reject = (over: { expectedVersion?: number; rejectCode?: string } = {}) => refusalOf(rejectErpSupplierBill(clerk, bill.id, { expectedVersion: 1, rejectCode: 'NOT_OURS', ...over }));
        expect(await reject({ rejectCode: 'UGLY' })).toBe('ERP_FIELD_INVALID:rejectCode');
        expect(await reject({ expectedVersion: 2 })).toBe('ERP_STALE_VERSION');
        brakes.intake = false;
        expect(await reject()).toBe('ERP_BILL_INTAKE_PAUSED');
        expect(await refusalOf(approveErpSupplierBill(controller, bill.id, approvalOf(number)))).toBe('ERP_BILL_INTAKE_PAUSED');
        brakes.intake = true;
        expect(await reject()).toBe('resolved');
        expect(await reject({ expectedVersion: 2 })).toBe('ERP_BILL_STATE');
        expect(await refusalOf(approveErpSupplierBill(controller, bill.id, approvalOf(number, { expectedVersion: 2 })))).toBe('ERP_BILL_STATE');
        expect(await getErpSupplierBill(clerk, bill.id)).toMatchObject({ status: 'REJECTED', rejectCode: 'NOT_OURS', decidedByUserId: clerk.userId, version: 2 });
        expect(await audited(bill.id)).toEqual(['ERP_SUPPLIER_BILL_CAPTURED', 'ERP_SUPPLIER_BILL_REJECTED']);
    });

    test('a decision that lost to another person\'s changes nothing', async () => {
        const decidedMeanwhile = (id: string) => (tx: Prisma.TransactionClient) => tx.erpSupplierBill.update({
            where: { id }, data: { status: 'REJECTED', rejectCode: 'DUPLICATE', decidedByUserId: owner.userId, decidedAt: new Date(), version: 2 },
        });
        const first = await captured(bookId, `LR-${++seq}`);
        const [rejected] = await meetAt(decidedMeanwhile(first.id), [() => rejectErpSupplierBill(clerk, first.id, { expectedVersion: 1, rejectCode: 'NOT_OURS' })]);
        expect(await resultOf(rejected)).toBe('ERP_STALE_VERSION');

        const number = `LA-${++seq}`;
        const second = await captured(bookId, number);
        const [approved] = await meetAt(decidedMeanwhile(second.id), [() => approveErpSupplierBill(controller, second.id, approvalOf(number))]);
        expect(await resultOf(approved)).toBe('ERP_STALE_VERSION');
        for (const id of [first.id, second.id]) {
            expect(await getErpSupplierBill(clerk, id)).toMatchObject({ status: 'REJECTED', rejectCode: 'DUPLICATE', grossMinor: null, version: 2 });
            expect(await audited(id)).toEqual(['ERP_SUPPLIER_BILL_CAPTURED']);
        }
    });

    test('a twin approved by another writer at the same moment leaves one approved bill', async () => {
        const own = await newSupplier();
        const number = `UQ-${++seq}`;
        const twin = await captured(bookId, number, { supplierId: own });
        const bill = await captured(bookId, number, { supplierId: own, extra: 'NOTE: another scan' });
        expect(bill).toMatchObject({ captureFlags: ['DUPLICATE_NUMBER'], duplicateOfBillId: twin.id });
        // Without the supplier's lock, so only the unique index stands between them.
        const approveTwin = (tx: Prisma.TransactionClient) => tx.erpSupplierBill.update({
            where: { id: twin.id },
            data: {
                status: 'APPROVED', billNumber: number, documentDay: new Date('2026-02-10'), dueDay: new Date('2026-03-12'), currency: 'EUR',
                linesJson: [{ vatRateBp: 2000, netMinor: 10000 }], netMinor: 10000, vatMinor: 2000, grossMinor: 12000, expenseAccountCode: '602',
                reviewFlags: [], decidedByUserId: owner.userId, decidedAt: new Date(), version: 2,
            },
        });
        const [r] = await meetAt(approveTwin, [() => approveErpSupplierBill(controller, bill.id, approvalOf(number, { acknowledgedFlags: ['DUPLICATE_NUMBER'] }))]);
        expect(await resultOf(r)).toBe('ERP_BILL_DUPLICATE');
        expect(await getErpSupplierBill(clerk, bill.id)).toMatchObject({ status: 'CAPTURED', version: 1 });
    });

    test('the list is one supplier\'s when asked, and pages without repeating a bill', async () => {
        const own = await newSupplier();
        const a = await captured(bookId, `PG-${++seq}`, { supplierId: own });
        const b = await captured(bookId, `PG-${++seq}`, { supplierId: own });
        const first = await listErpSupplierBills(clerk, { supplierId: own, limit: 1 });
        expect(first).toMatchObject({ items: [{ id: b.id }], nextCursor: b.id });
        const second = await listErpSupplierBills(clerk, { supplierId: own, limit: 1, cursor: b.id });
        expect(second).toMatchObject({ items: [{ id: a.id }], nextCursor: null });
    });

    test('a stored original that was replaced, grew or was flagged is not served', async () => {
        const bill = await captured(bookId, `FL-${++seq}`);
        const file = await prisma.fileRecord.findFirstOrThrow({ where: { id: bill.fileRecordId, tenantId: w.T1 }, orderBy: { id: 'asc' }, select: { pathKey: true } });
        const original = (await readErpSupplierBillFile(clerk, bill.id)).bytes;
        const store = (bytes: Buffer) => getStorageProvider().write(file.pathKey, bytes, { mimeType: 'text/plain' });
        const read = () => refusalOf(readErpSupplierBillFile(clerk, bill.id));
        // Read from the store its record names, also once another one is configured.
        expect(await afterTheStoreChanged(read)).toBe('resolved');

        const sameLength = Buffer.from(original);
        sameLength[0] ^= 1;
        await store(sameLength);
        expect(await read()).toBe('ERP_BILL_FILE_ALTERED');
        await store(Buffer.concat([original, Buffer.from('\n')]));
        expect(await read()).toBe('ERP_BILL_FILE_ALTERED');
        await store(Buffer.alloc(ERP_BILL_MAX_BYTES + 1));
        expect(await read()).toBe('ERP_BILL_FILE_ALTERED');
        await store(original);
        expect(await read()).toBe('resolved');

        await prisma.fileRecord.update({ where: { id: bill.fileRecordId }, data: { scanStatus: 'INFECTED' } });
        expect(await read()).toBe('status-403');
    });
});

describe('posting a document', () => {
    test('a refused sales posting names its field and writes no journal', async () => {
        const doc = await issued(bookId, customerId);
        const refused = (over: Partial<ErpSalesPostingInput>, id = doc.id) => refusalOf(postErpSalesDocument(clerk, id, { ...SALES, expectedVersion: 1, ...over }));
        expect(await refused({ receivableAccount: 'clients' })).toBe('ERP_FIELD_INVALID:receivableAccount');
        expect(await refused({ rate: '0' })).toBe('ERP_FIELD_INVALID:rate');
        expect(await refused({ recognitionDay: 'soon' })).toBe('ERP_FIELD_INVALID:recognitionDay');
        expect(await refused({ accrualAccount: '703' })).toBe('ERP_FIELD_INVALID:accrualAccount');
        expect(await refused({ vatAccount: null })).toBe('ERP_POSTING_VAT_ACCOUNT_MISSING:vatAccount');
        expect(await refused({ recognitionDay: '2026-03-01' })).toBe('ERP_POSTING_ACCRUAL_ACCOUNT_MISSING:accrualAccount');
        expect(await refused({ expectedVersion: 2 })).toBe('ERP_STALE_VERSION');
        expect(await refused({}, MALFORMED)).toBe('status-404');
        expect(await refused({}, UNKNOWN)).toBe('status-404');
        expect(await prisma.erpSourceEvent.count({ where: { tenantId: w.T1, sourceId: doc.id } })).toBe(0);
        expect(await getErpSalesDocument(clerk, doc.id)).toMatchObject({ journalId: null, version: 1 });
    });

    test('a note and an advance recognise no revenue on another day', async () => {
        const doc = await issued(bookId, customerId);
        const note = await issueErpSalesNote(clerk, doc.id, noteOf());
        const advance = await issued(bookId, customerId, { advance: true });
        for (const d of [note, advance]) {
            expect(await refusalOf(postErpSalesDocument(clerk, d.id, { ...SALES, accrualAccount: '499', recognitionDay: '2026-03-20', expectedVersion: 1 })))
                .toBe('ERP_POSTING_RECOGNITION_NOT_AN_INVOICE:recognitionDay');
        }
    });

    test('a posting that waited behind a void writes no journal', async () => {
        const doc = await issued(bookId, customerId);
        const [voided, posted] = await meetAt(holdKey(`erp-book:${bookId}`), [
            () => voidErpSalesDocument(clerk, doc.id, { expectedVersion: 1, voidCode: 'ISSUED_IN_ERROR' }),
            () => postErpSalesDocument(clerk, doc.id, { ...SALES, expectedVersion: 1 }),
        ]);
        expect(await resultOf(voided)).toBe('resolved');
        expect(await resultOf(posted)).toBe('ERP_SALES_DOCUMENT_STATE');
        expect(await prisma.erpSourceEvent.count({ where: { tenantId: w.T1, sourceId: doc.id } })).toBe(0);
        expect(await getErpSalesDocument(clerk, doc.id)).toMatchObject({ status: 'VOIDED', journalId: null });
    });

    test('a void that waited behind a posting is refused: the document is corrected by a note', async () => {
        const doc = await issued(bookId, customerId);
        const [posted, voided] = await meetAt(holdKey(`erp-book:${bookId}`), [
            () => postErpSalesDocument(clerk, doc.id, { ...SALES, expectedVersion: 1 }),
            () => voidErpSalesDocument(clerk, doc.id, { expectedVersion: 1, voidCode: 'ISSUED_IN_ERROR' }),
        ]);
        expect(await resultOf(posted)).toBe('resolved');
        expect(await resultOf(voided)).toBe('ERP_SALES_CORRECT_BY_NOTE');
        const now = await getErpSalesDocument(clerk, doc.id);
        expect(now).toMatchObject({ status: 'ISSUED', version: 2 });
        expect(now.journalId).not.toBeNull();
    });

    test('a refused bill posting names its field, and a captured bill is not posted', async () => {
        const number = `BP-${++seq}`;
        const bill = await captured(bookId, number);
        const refused = (over: Record<string, unknown>, id = bill.id) => refusalOf(postErpSupplierBill(clerk, id, { ...BILLS, expectedVersion: 2, ...over } as ErpBillPostingInput));
        expect(await refused({ expectedVersion: 1 })).toBe('ERP_BILL_STATE');
        await approveErpSupplierBill(controller, bill.id, approvalOf(number));
        expect(await refused({ expectedVersion: 1 })).toBe('ERP_STALE_VERSION');
        expect(await refused({ payableAccount: '' })).toBe('ERP_FIELD_INVALID:payableAccount');
        expect(await refused({ payableAccount: '411' })).toBe('ERP_POSTING_ACCOUNT_ROLE:payableAccount');
        expect(await refused({ payableAccount: '409' })).toBe('ERP_ACCOUNT_UNKNOWN:payableAccount');
        expect(await refused({ vatRecoverable: 'yes' })).toBe('ERP_FIELD_INVALID:vatRecoverable');
        expect(await refused({ rate: '1,95583' })).toBe('ERP_FIELD_INVALID:rate');
        expect(await refused({ vatAccount: null })).toBe('ERP_POSTING_VAT_ACCOUNT_MISSING:vatAccount');
        expect(await refused({}, MALFORMED)).toBe('status-404');
        expect(await refused({}, UNKNOWN)).toBe('status-404');
        expect(await prisma.erpSourceEvent.count({ where: { tenantId: w.T1, sourceId: bill.id } })).toBe(0);
    });

    test('a bill in another currency is posted at the rate named, in the period\'s currency', async () => {
        const own = await newSupplier();
        const number = `FX-${++seq}`;
        const bill = await captured(bookId, number, { supplierId: own });
        await approveErpSupplierBill(controller, bill.id, approvalOf(number, { currency: 'USD' }));
        expect((await getErpSupplierBill(clerk, bill.id)).correctedFields).toContain('currency');
        // No rate is assumed.
        expect(await refusalOf(postErpSupplierBill(clerk, bill.id, { ...BILLS, expectedVersion: 2 }))).toContain('ERP_FIELD_INVALID');
        const posted = await postErpSupplierBill(clerk, bill.id, { ...BILLS, expectedVersion: 2, rate: '0.9' });
        expect(posted).toMatchObject({ replayed: false, bill: { version: 3, journalId: posted.journals[0].journalId } });
        const items = await listErpOpenItems(clerk, bookId, { counterparty: 'SUPPLIER', counterpartyId: own, asOfDay: '2026-02-28' });
        expect(items.items).toMatchObject([{ currency: 'EUR', amount: '-108.00', owed: '108.00', dueDay: '2026-03-12' }]);
        expect(await postErpSupplierBill(clerk, bill.id, { ...BILLS, expectedVersion: 2, rate: '0.9' })).toMatchObject({ replayed: true, bill: { version: 3 } });
        expect(await audited(bill.id)).toEqual(['ERP_SUPPLIER_BILL_CAPTURED', 'ERP_SUPPLIER_BILL_APPROVED', 'ERP_SUPPLIER_BILL_POSTED']);
    });
});

describe('reading open items', () => {
    test('a reading names what is wrong with it, and another workspace\'s book is a 404', async () => {
        const list = (over: Record<string, unknown>, id = bookId, ctx = clerk) => refusalOf(listErpOpenItems(ctx, id, { counterparty: 'CUSTOMER', ...over }));
        expect(await list({ counterparty: 'BANK' })).toBe('ERP_FIELD_INVALID:counterparty');
        expect(await list({ asOfDay: '2026-13-01' })).toBe('ERP_FIELD_INVALID:asOfDay');
        expect(await list({ counterpartyId: MALFORMED })).toBe('ERP_FIELD_INVALID:counterpartyId');
        expect(await list({}, MALFORMED)).toBe('status-404');
        expect(await list({}, bookId, foreign)).toBe('status-404');
        const aging = (over: Record<string, unknown>) => refusalOf(getErpAging(clerk, bookId, { counterparty: 'CUSTOMER', ...over }));
        expect(await aging({ counterparty: 'BANK' })).toBe('ERP_FIELD_INVALID:counterparty');
        expect(await aging({ asOfDay: 'today' })).toBe('ERP_FIELD_INVALID:asOfDay');
        const statement = (over: Record<string, unknown>) =>
            refusalOf(getErpStatement(clerk, bookId, { counterparty: 'CUSTOMER', counterpartyId: customerId, fromDay: '2026-02-01', toDay: '2026-02-28', ...over }));
        expect(await statement({ counterpartyId: MALFORMED })).toBe('ERP_FIELD_INVALID:counterpartyId');
        expect(await statement({ fromDay: '2026-02' })).toBe('ERP_FIELD_INVALID:fromDay');
        expect(await statement({ toDay: '2026-02-29' })).toBe('ERP_FIELD_INVALID:toDay');
        expect(await statement({ fromDay: '2026-03-01' })).toBe('ERP_FIELD_INVALID:fromDay');
    });

    test('a counterparty that never bought has an empty statement, and a reading without a day is today\'s', async () => {
        const nobody = await newCustomer();
        expect(await getErpStatement(clerk, bookId, { counterparty: 'CUSTOMER', counterpartyId: nobody, fromDay: '2026-02-01', toDay: '2026-02-28' }))
            .toMatchObject({ balances: [], lines: [], allocations: [] });
        const before = new Date().toISOString().slice(0, 10);
        const list = await listErpOpenItems(clerk, bookId, { counterparty: 'CUSTOMER', counterpartyId: nobody });
        const aging = await getErpAging(clerk, bookId, { counterparty: 'CUSTOMER' });
        const after = new Date().toISOString().slice(0, 10);
        expect([before, after]).toContain(list.asOfDay);
        expect([before, after]).toContain(aging.asOfDay);
        expect(list.items).toEqual([]);
    });

    test('levs and euro are never added together: aging and a statement keep them apart', async () => {
        const id = await newBook({ from: '2025-12', months: ['2026-01', '2026-02'] });
        const buyer = await newCustomer();
        const other = await newCustomer();
        await receivable(id, buyer, { day: '2025-12-10', dueDay: '2026-01-10' });
        await receivable(id, buyer, { day: '2026-02-10', dueDay: '2026-04-30' });
        await receivable(id, other, { day: '2026-02-10', dueDay: '2026-02-20' });

        const aging = await getErpAging(clerk, id, { counterparty: 'CUSTOMER', asOfDay: '2026-02-28' });
        expect(aging.rows).toHaveLength(3);
        expect(aging.totals).toMatchObject([
            { currency: 'BGN', total: '120.00', buckets: { DAYS_31_60: '120.00', NOT_DUE: '0.00' } },
            { currency: 'EUR', total: '240.00', buckets: { NOT_DUE: '120.00', DAYS_1_30: '120.00' } },
        ]);
        const statement = await getErpStatement(clerk, id, { counterparty: 'CUSTOMER', counterpartyId: buyer, fromDay: '2026-01-01', toDay: '2026-02-28' });
        expect(statement.balances).toMatchObject([
            { currency: 'BGN', opening: '120.00', movement: '0.00', closingBalance: '120.00' },
            { currency: 'EUR', opening: '0.00', movement: '120.00', closingBalance: '120.00' },
        ]);
        expect(statement.lines.map((l) => l.currency)).toEqual(['EUR']);
    });
});

describe('matching and disputing', () => {
    test('a refused match names its field and matches nothing', async () => {
        const { doc, itemId } = await receivable(bookId, await newCustomer());
        const credit = await creditItem(doc.id, 5000);
        const refused = (over: Partial<ErpAllocationInput>) => refusalOf(allocateErpOpenItems(clerk, bookId, match(itemId, credit, '10.00', over)));
        expect(await refused({ debitItemId: MALFORMED })).toBe('ERP_FIELD_INVALID:debitItemId');
        expect(await refused({ creditItemId: MALFORMED })).toBe('ERP_FIELD_INVALID:creditItemId');
        expect(await refused({ creditItemId: itemId })).toBe('ERP_FIELD_INVALID:creditItemId');
        expect(await refused({ amount: '0.00' })).toBe('ERP_FIELD_INVALID:amount');
        expect(await refused({ amount: '1.001' })).toBe('ERP_FIELD_INVALID:amount');
        expect(await refused({ allocationDay: '10.03.2026' })).toBe('ERP_FIELD_INVALID:allocationDay');
        expect(await refused({ debitItemId: UNKNOWN })).toBe('status-404');
        expect(await refused({ creditItemId: UNKNOWN })).toBe('status-404');
        // The sides swapped, or a day before the credit existed.
        expect(await refused({ debitItemId: credit, creditItemId: itemId })).toBe('ERP_ALLOCATION_INVALID');
        expect(await refused({ allocationDay: '2026-03-01' })).toBe('ERP_ALLOCATION_INVALID');
        expect(await prisma.erpAllocation.count({ where: { tenantId: w.T1, debitItemId: { in: [itemId, credit] } } })).toBe(0);
    });

    test('a match is reversed once: the same answer repeats it, another is refused', async () => {
        const { doc, itemId } = await receivable(bookId, await newCustomer());
        const credit = await creditItem(doc.id, 5000);
        const { allocation } = await allocateErpOpenItems(clerk, bookId, match(itemId, credit, '60.00'));
        const reverse = (over: { expectedVersion?: number; reversalCode?: string } = {}, id = allocation.id) =>
            reverseErpAllocation(clerk, id, { expectedVersion: 1, reversalCode: 'WRONG_ITEM', ...over });
        expect(await refusalOf(reverse({}, MALFORMED))).toBe('status-404');
        expect(await refusalOf(reverse({}, UNKNOWN))).toBe('status-404');
        expect(await refusalOf(reverse({ reversalCode: 'REGRET' }))).toBe('ERP_FIELD_INVALID:reversalCode');
        expect(await refusalOf(reverse({ expectedVersion: 2 }))).toBe('ERP_STALE_VERSION');
        const first = await reverse();
        expect(first.allocation).toMatchObject({ reversed: true, reversalCode: 'WRONG_ITEM', reversedByUserId: clerk.userId, version: 2 });
        expect(await reverse()).toEqual(first);
        expect(await refusalOf(reverse({ reversalCode: 'WRONG_AMOUNT' }))).toBe('ERP_ALLOCATION_REVERSED');
        expect(await audited(allocation.id)).toEqual(['ERP_ALLOCATION_RECORDED', 'ERP_ALLOCATION_REVERSED']);
    });

    test('two people reversing one match, or resolving one dispute, at once: one does it and one is told it is stale', async () => {
        const { doc, itemId } = await receivable(bookId, await newCustomer());
        const credit = await creditItem(doc.id, 5000);
        const { allocation } = await allocateErpOpenItems(clerk, bookId, match(itemId, credit, '60.00'));
        const reversals = await meetAt(holdKey(`erp-book:${bookId}`), [
            () => reverseErpAllocation(clerk, allocation.id, { expectedVersion: 1, reversalCode: 'WRONG_ITEM' }),
            () => reverseErpAllocation(controller, allocation.id, { expectedVersion: 1, reversalCode: 'WRONG_AMOUNT' }),
        ]);
        expect(await Promise.all(reversals.map(resultOf))).toEqual(['resolved', 'ERP_STALE_VERSION']);
        expect(await audited(allocation.id)).toEqual(['ERP_ALLOCATION_RECORDED', 'ERP_ALLOCATION_REVERSED']);

        const { dispute } = await raiseErpOpenItemDispute(clerk, itemId, { amount: '20.00', disputeCode: 'PRICE', commandId: cmd() });
        const resolutions = await meetAt(holdKey(`erp-book:${bookId}`), [
            () => resolveErpOpenItemDispute(clerk, dispute.id, { expectedVersion: 1, resolutionCode: 'UPHELD' }),
            () => resolveErpOpenItemDispute(controller, dispute.id, { expectedVersion: 1, resolutionCode: 'WITHDRAWN' }),
        ]);
        expect(await Promise.all(resolutions.map(resultOf))).toEqual(['resolved', 'ERP_STALE_VERSION']);
        const kept = await prisma.erpOpenItemDispute.findFirstOrThrow({ where: { id: dispute.id, tenantId: w.T1 }, orderBy: { id: 'asc' }, select: { resolutionCode: true, resolvedByUserId: true } });
        expect(kept).toEqual({ resolutionCode: 'UPHELD', resolvedByUserId: clerk.userId });
    });

    test('a dispute is at most the item, raised once per command and resolved once', async () => {
        const { itemId } = await receivable(bookId, await newCustomer());
        const raise = (over: Record<string, unknown> = {}, id = itemId) => raiseErpOpenItemDispute(clerk, id, { amount: '20.00', disputeCode: 'QUALITY', commandId: cmd(), ...over });
        expect(await refusalOf(raise({}, MALFORMED))).toBe('status-404');
        expect(await refusalOf(raise({}, UNKNOWN))).toBe('status-404');
        expect(await refusalOf(raise({ disputeCode: 'COLOUR' }))).toBe('ERP_FIELD_INVALID:disputeCode');
        expect(await refusalOf(raise({ amount: '-1.00' }))).toBe('ERP_FIELD_INVALID:amount');
        expect(await refusalOf(raise({ amount: '120.01' }))).toBe('ERP_DISPUTE_INVALID');
        const commandId = cmd();
        const first = await raise({ commandId });
        expect(first.dispute).toMatchObject({ status: 'OPEN', amount: '20.00', version: 1, resolvedAt: null });
        expect(await raise({ commandId })).toEqual(first);
        expect(await refusalOf(raise({ commandId, amount: '21.00' }))).toBe('ERP_COMMAND_REUSED');
        expect(await refusalOf(raise())).toBe('ERP_DISPUTE_OPEN');

        const resolve = (over: { expectedVersion?: number; resolutionCode?: string } = {}, id = first.dispute.id) =>
            resolveErpOpenItemDispute(clerk, id, { expectedVersion: 1, resolutionCode: 'CREDITED', ...over });
        expect(await refusalOf(resolve({}, MALFORMED))).toBe('status-404');
        expect(await refusalOf(resolve({}, UNKNOWN))).toBe('status-404');
        expect(await refusalOf(resolve({ resolutionCode: 'IGNORED' }))).toBe('ERP_FIELD_INVALID:resolutionCode');
        expect(await refusalOf(resolve({ expectedVersion: 2 }))).toBe('ERP_STALE_VERSION');
        const done = await resolve();
        expect(done.dispute).toMatchObject({ status: 'RESOLVED', resolutionCode: 'CREDITED', resolvedByUserId: clerk.userId, version: 2 });
        expect(await resolve()).toEqual(done);
        expect(await refusalOf(resolve({ resolutionCode: 'UPHELD' }))).toBe('ERP_DISPUTE_RESOLVED');
        expect(await audited(first.dispute.id)).toEqual(['ERP_DISPUTE_RAISED', 'ERP_DISPUTE_RESOLVED']);
    });
});

describe('due reminders', () => {
    /** An overdue item whose reminder was queued while the channel was down. */
    async function queuedWhileDown(id: string, buyer: string) {
        const r = await receivable(id, buyer);
        mockSink.failNext = true;
        await expect(runErpDueReminders(clerk, id, { asOfDay: '2026-05-05' })).rejects.toThrow('the sink is down');
        expect(testSinkMessages()).toEqual([]);
        return r;
    }
    const kept = (itemId: string) => prisma.erpDueReminder.findMany({
        where: { tenantId: w.T1, openItemId: itemId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { reminderStage: true, outstandingMinor: true, deliveryStatus: true, withdrawnReason: true },
    });

    test('nothing due writes and sends nothing', async () => {
        const id = await newBook();
        await receivable(id, customerId);
        expect(await refusalOf(runErpDueReminders(clerk, id, { asOfDay: 'today' }))).toBe('ERP_FIELD_INVALID:asOfDay');
        expect(await refusalOf(runErpDueReminders(clerk, UNKNOWN, { asOfDay: '2026-05-05' }))).toBe('status-404');
        expect(await runErpDueReminders(clerk, id, { asOfDay: '2026-04-01' })).toMatchObject({ written: 0, sent: 0, withdrawn: 0, replaced: 0 });
        expect(testSinkMessages()).toEqual([]);
        expect(await audited(id)).not.toContain('ERP_DUE_REMINDERS_QUEUED');
    });

    test('a reminder queued before a part payment is replaced by one stating what is owed now, even by an earlier-dated run', async () => {
        const id = await newBook();
        const { doc, itemId } = await queuedWhileDown(id, customerId);
        const credit = await creditItem(doc.id, 2500);
        await allocateErpOpenItems(clerk, id, match(itemId, credit, '30.00'));
        // Dated before the match: read as of its own day it would still say 120.00.
        expect(await runErpDueReminders(clerk, id, { asOfDay: '2026-03-01' })).toMatchObject({ written: 0, sent: 1, withdrawn: 1, replaced: 1 });
        expect(testSinkMessages()).toMatchObject([{ stage: 'OVERDUE', outstandingMinor: 9000, currency: 'EUR', documentRef: doc.documentNumber }]);
        expect(await kept(itemId)).toEqual([
            { reminderStage: 'OVERDUE', outstandingMinor: 12000, deliveryStatus: 'WITHDRAWN', withdrawnReason: 'AMOUNT_CHANGED' },
            { reminderStage: 'OVERDUE', outstandingMinor: 9000, deliveryStatus: 'SENT', withdrawnReason: null },
        ]);
        expect(await audited(id)).toContain('ERP_DUE_REMINDERS_WITHDRAWN');
        // The stage was sent; the same day again sends nothing.
        expect(await runErpDueReminders(clerk, id, { asOfDay: '2026-05-05' })).toMatchObject({ written: 0, sent: 0 });
    });

    test('a reminder queued for what was since settled or disputed is withdrawn and never replaced', async () => {
        const id = await newBook();
        const settled = await queuedWhileDown(id, customerId);
        const credit = await creditItem(settled.doc.id, 10000);
        await allocateErpOpenItems(clerk, id, match(settled.itemId, credit, '120.00'));
        // The failed run had withdrawn the settled one; it rolled back with the rest.
        const other = await queuedWhileDown(id, await newCustomer());
        expect(await kept(settled.itemId)).toMatchObject([{ deliveryStatus: 'QUEUED' }]);
        await raiseErpOpenItemDispute(clerk, other.itemId, { amount: '1.00', disputeCode: 'PRICE', commandId: cmd() });
        expect(await runErpDueReminders(clerk, id, { asOfDay: '2026-05-05' })).toMatchObject({ written: 0, sent: 0, withdrawn: 2, replaced: 0 });
        expect(await kept(settled.itemId)).toMatchObject([{ deliveryStatus: 'WITHDRAWN', withdrawnReason: 'SETTLED' }]);
        expect(await kept(other.itemId)).toMatchObject([{ deliveryStatus: 'WITHDRAWN', withdrawnReason: 'DISPUTED' }]);
        expect(testSinkMessages()).toEqual([]);
    });
});
