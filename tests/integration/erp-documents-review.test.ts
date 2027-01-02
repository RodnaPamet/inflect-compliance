/**
 * P16.H — HARDENING REVIEW OF ISSUANCE, BILL CAPTURE AND OPEN ITEMS
 * (Inflect Business), against the real database with row-level security
 * live, real route handlers and an API key holding every scope (`*`).
 *
 * The workspace holds ERP alone, in an EXPLICIT organization: no CRM, GRC
 * or Audit. The review re-checks the release gate end to end and then tries
 * to disprove it with the challenge "an issued number is reused":
 * - issuance raced from several sessions;
 * - a commit and a rendering interrupted, then retried from a new session;
 * - a posting interrupted before its stamp;
 * - a reminder run twice;
 * - a differently scanned copy of a bill already approved and posted.
 *
 * It also covers:
 * - a credit note across a closed period;
 * - OCR misreads that reach the ledger only once corrected;
 * - the module and permission boundaries;
 * - the recovery brakes;
 * - the НАП payment channel classification.
 */
import { randomUUID } from 'crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { NextRequest } from 'next/server';
import { PrismaClient } from '@prisma/client';
import { withoutNamedAddresses } from '../helpers/erp-public-sources';
import { prismaTestClient } from '../helpers/db';
import { repoRelativeFiles } from '../helpers/repo-files';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { lockPeriodForTest } from '../helpers/erp-close';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import type { RequestContext } from '@/app-layer/types';
import { createErpBook, decideErpAccountingPolicy, draftErpAccountingPolicy, getErpBook, openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { createErpAccount } from '@/app-layer/usecases/erp/ledger-accounts';
import { bindErpSource, createErpIssuerRoute } from '@/app-layer/usecases/erp/routing';
import { addErpTaxRegistration, createErpCustomer, createErpSupplier } from '@/app-layer/usecases/erp/master-records';
import {
    getErpSalesDocument, issueErpSalesInvoice, issueErpSalesNote, listErpSalesDocuments, renderErpSalesDocument, voidErpSalesDocument,
} from '@/app-layer/usecases/erp/sales-documents';
import {
    approveErpSupplierBill, captureErpSupplierBill, readErpSupplierBillFile, rejectErpSupplierBill,
} from '@/app-layer/usecases/erp/supplier-bills';
import { postErpSalesDocument, postErpSupplierBill } from '@/app-layer/usecases/erp/document-posting';
import { allocateErpOpenItems, getErpAging, raiseErpOpenItemDispute } from '@/app-layer/usecases/erp/open-items';
import { getErpSubledgerReconciliation, getErpTrialBalance } from '@/app-layer/usecases/erp/ledger-reports';
import { clearTestSink, testSinkAttempts, testSinkMessages, ERP_REMINDER_DELIVERY_ACTIVE } from '@/lib/erp/reminder-sink';
import { ERP_MANIFEST } from '@/lib/modules/erp/manifest';
import * as salesRoute from '@/app/api/t/[tenantSlug]/erp/sales-documents/route';
import * as salesDocRoute from '@/app/api/t/[tenantSlug]/erp/sales-documents/[documentId]/document/route';
import * as billsRoute from '@/app/api/t/[tenantSlug]/erp/supplier-bills/route';
import * as agingRoute from '@/app/api/t/[tenantSlug]/erp/books/[bookId]/aging/route';
import { readAndSendReminders } from '../helpers/erp-reminders';
import * as remindersRoute from '@/app/api/t/[tenantSlug]/erp/books/[bookId]/due-reminders/route';
import * as accountsRoute from '@/app/api/t/[tenantSlug]/crm/accounts/route';
import * as controlsRoute from '@/app/api/t/[tenantSlug]/controls/route';
import * as searchRoute from '@/app/api/t/[tenantSlug]/search/route';
import { openErpAreas } from '../helpers/erp-cutover-fixture';

jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { ...actual, scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }) };
});

// The brakes are leaf modules, so recovery is rehearsed without editing them.
const brakes = { issuance: true, intake: true, posting: true };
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
jest.mock('@/lib/erp/posting-brake', () => ({
    get ERP_POSTING_ACTIVE() {
        return brakes.posting;
    },
}));

// Rendering interrupted: the renderer throws while set, mid-issuance or on a
// later read of the document.
const interrupt = { render: false };
jest.mock('@/lib/erp/sales', () => {
    const actual = jest.requireActual('@/lib/erp/sales');
    return {
        ...actual,
        renderSalesDocument: (...args: unknown[]) => {
            if (interrupt.render) throw new Error('simulated renderer interruption');
            return (actual.renderSalesDocument as (...a: unknown[]) => string)(...args);
        },
    };
});

// A worker that dies before its commit: the audit write of one action throws
// once, inside the transaction, so everything it wrote rolls back.
const crash = { onAction: null as string | null };
jest.mock('@/app-layer/events/audit', () => {
    const actual = jest.requireActual('@/app-layer/events/audit');
    return {
        ...actual,
        logEvent: (...args: unknown[]) => {
            const entry = args[2] as { action?: string } | undefined;
            if (crash.onAction !== null && entry?.action === crash.onAction) {
                crash.onAction = null;
                throw new Error('simulated worker crash');
            }
            return (actual.logEvent as (...a: unknown[]) => unknown)(...args);
        },
    };
});

// The channel fails on demand, as a mail server would mid-run.
const mockSink = { failNext: false };
jest.mock('@/lib/erp/reminder-sink', () => {
    const actual = jest.requireActual('@/lib/erp/reminder-sink');
    return {
        ...actual,
        deliverToTestSink: (...args: unknown[]) => {
            if (mockSink.failNext) {
                mockSink.failNext = false;
                throw new Error('simulated channel outage');
            }
            return (actual.deliverToTestSink as (...a: unknown[]) => unknown)(...args);
        },
    };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const w = ledgerWorld(prisma, 'erpdr', { explicitT1: true });

let seq = 0;
const cmd = () => `rev-${randomUUID().slice(0, 8)}-${++seq}`;
const keys: Record<string, string> = {};
let bookId = '';
let customerId = '';
let supplierId = '';

const SALES = { receivableAccount: '411', revenueAccount: '703', vatAccount: '4532' };
const BILL_POSTING = { payableAccount: '401', vatAccount: '4531' };
// Four units at €100 net with an illustrative €80 VAT.
const FOUR_UNITS = [1, 2, 3, 4].map((n) => ({ label: `Unit ${n}`, netMinor: 10000, vatRateBp: 2000 }));

// Built at run time so no literal account number sits in the source.
function validIban(country: string, bban: string): string {
    const moved = `${bban}${country}00`;
    let rest = 0;
    for (const ch of moved) {
        const digits = /[A-Z]/.test(ch) ? String(ch.charCodeAt(0) - 55) : ch;
        for (const d of digits) rest = (rest * 10 + Number(d)) % 97;
    }
    return `${country}${String(98 - rest).padStart(2, '0')}${bban}`;
}
const IBAN = validIban('BG', 'BNBG96611020345678');

/** A bill as the synthetic OCR provider reads it; `extra` changes the bytes only. */
function bill(over: Record<string, string | null> = {}, extra = ''): Uint8Array {
    const f: Record<string, string | null> = {
        SUPPLIER_VAT: 'BG123456789 @9800', NUMBER: '0000005001 @9900', DATE: '2026-02-10 @9700', DUE: '2026-03-12 @9500',
        CURRENCY: 'EUR @9900', TOTAL_NET: '100.00', TOTAL_VAT: '20.00', TOTAL: '120.00 @9600', IBAN: `${IBAN} @9300`, ...over,
    };
    const body = Object.entries(f).filter(([, v]) => v !== null).map(([k, v]) => `${k}: ${v}`).join('\n');
    return Buffer.from(`${body}\nLINE: 2000 100.00 @9400\n${extra}`, 'utf8');
}

const approval = (number: string, over: Record<string, unknown> = {}) => ({
    expectedVersion: 1, billNumber: number, documentDay: '2026-02-10', dueDay: '2026-03-12', currency: 'EUR',
    lines: [{ vatRateBp: 2000, net: '100.00' }], total: '120.00', iban: IBAN, expenseAccountCode: '602', acknowledgedFlags: [] as string[],
    ...over,
});

async function openBook(code: string, taxpayerId: string): Promise<string> {
    const clerk = await w.ctxOf(w.T1, 'clerk');
    const owner = await w.ctxOf(w.T1, 'owner');
    const book = await createErpBook(clerk, { code, entityLabel: `Review ${code} Ltd`, taxpayerId, openingPeriod: '2026-01' });
    for (const p of ['2026-02', '2026-03', '2026-04', '2026-05']) await openErpFiscalPeriod(clerk, book.id, { periodCode: p });
    const draft = await draftErpAccountingPolicy(clerk, book.id, {
        effectiveFrom: '2026-01-01', vatStatus: 'REGISTERED', documentSeries: [{ documentKind: 'INVOICE', prefix: '', nextNumber: 1 }],
    });
    await decideErpAccountingPolicy(owner, draft.id, { decision: 'APPROVE', contentHash: draft.contentHash });
    await openErpAreas(prisma, { tenantId: w.T1, bookId: book.id, ownerUserId: w.user.owner, controllerUserId: w.user.controller });
    await createErpIssuerRoute(owner, book.id, { issuer: 'NATIVE_ERP', effectiveFrom: '2026-01-01' });
    const acct = (c: string, nature: 'DEBIT' | 'CREDIT', extra: Record<string, unknown> = {}) =>
        createErpAccount(clerk, book.id, { code: c, label: `Account ${c}`, nature, kind: 'POSTING', effectiveFrom: '2026-01-01', ...extra });
    await acct('411', 'DEBIT', { controlKind: 'RECEIVABLE' });
    await acct('703', 'CREDIT');
    await acct('4532', 'CREDIT', { controlKind: 'VAT' });
    await acct('4531', 'DEBIT', { controlKind: 'VAT' });
    await acct('401', 'CREDIT', { controlKind: 'PAYABLE' });
    await acct('602', 'DEBIT');
    return book.id;
}

async function source(ctx: RequestContext, book = bookId, day = '2026-02-10', lines = FOUR_UNITS) {
    return bindErpSource(ctx, {
        bookId: book, eventId: `evt-${randomUUID()}`, sourceKind: 'NATIVE_ORDER', sourceRef: `SO-${++seq}`, sourceRevision: 1,
        contractVersion: 'erp-source/1', documentDay: day, currency: 'EUR', lines,
    });
}

const invoiceInput = (routedSourceId: string, over: Record<string, unknown> = {}) => ({
    commandId: cmd(), routedSourceId, lines: FOUR_UNITS, customerId, issueDay: '2026-02-10', dueDay: '2026-04-30',
    paymentChannel: 'BANK_TRANSFER' as const, ...over,
}) as Parameters<typeof issueErpSalesInvoice>[1];

/** The billing journal a posting wrote (or replayed). */
const billingOf = (r: { journals: Array<{ effectType: string; journalId: string }> }) => {
    const j = r.journals.find((x) => x.effectType === 'BILLING');
    if (!j) throw new Error('no billing journal');
    return j.journalId;
};

/** Signed sums of a journal's lines, by account code. */
async function sumsOf(journalId: string): Promise<Record<string, number>> {
    const lines = await prisma.erpJournalLine.findMany({ where: { journalId }, select: { debitMinor: true, creditMinor: true, account: { select: { code: true } } } });
    const out: Record<string, number> = {};
    for (const l of lines) out[l.account.code] = (out[l.account.code] ?? 0) + l.debitMinor - l.creditMinor;
    return out;
}

const numbersIn = async (book: string) => (await prisma.erpSalesDocument.findMany({
    where: { tenantId: w.T1, bookId: book, documentNumber: { not: null } }, select: { documentNumber: true },
})).map((d) => Number(d.documentNumber)).sort((a, b) => a - b);

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
/** One request to a real route handler, as an API client holding a `*` key. */
async function call(handler: unknown, method: string, url: string, tenant: string, body?: unknown, params: Record<string, string> = {}) {
    const headers = new Headers({ authorization: `Bearer ${keys[tenant]}` });
    if (body !== undefined) headers.set('content-type', 'application/json');
    const req = new NextRequest(`http://localhost${url}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const res = await (handler as Handler)(req, { params: Promise.resolve({ tenantSlug: tenant, ...params }) });
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    const reason = (json?.error as { details?: { reason?: string } } | undefined)?.details?.reason ?? null;
    return { status: res.status, json, reason };
}

beforeAll(async () => {
    await w.setUp();
    for (const t of [w.T1, w.T3]) {
        const { plaintext, keyHash, keyPrefix } = generateApiKey();
        const owner = t === w.T1 ? w.user.owner : w.user.owner3;
        await prisma.tenantApiKey.create({ data: { tenantId: t, name: `erpdr-${t}`, keyPrefix, keyHash, scopes: ['*'], createdById: owner } });
        keys[t] = plaintext;
    }
    bookId = await openBook('REV', '200000401');
    const clerk = await w.ctxOf(w.T1, 'clerk');
    customerId = (await createErpCustomer(clerk, { legalName: 'Findable Buyer OOD', countryCode: 'BG' })).id;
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
        (q) => prisma.tenantApiKey.deleteMany(q),
    ]);
    await prisma.$disconnect();
});

afterEach(() => {
    brakes.issuance = true;
    brakes.intake = true;
    brakes.posting = true;
    interrupt.render = false;
    crash.onAction = null;
});

describe('release gate', () => {
    test('four units at €100 with €80 VAT: €480 receivable, €400 revenue, €80 output tax; one bill imported twice is one payable', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const controller = await w.ctxOf(w.T1, 'controller');
        const doc = await issueErpSalesInvoice(clerk, invoiceInput((await source(clerk)).id));
        expect(doc).toMatchObject({ status: 'ISSUED', netMinor: 40000, vatMinor: 8000, grossMinor: 48000 });
        const posted = await postErpSalesDocument(clerk, doc.id, { ...SALES, expectedVersion: doc.version });
        expect(await sumsOf(billingOf(posted))).toEqual({ 411: 48000, 703: -40000, 4532: -8000 });
        const receivable = await prisma.erpOpenItem.findMany({ where: { tenantId: w.T1, bookId, journalId: billingOf(posted) } });
        expect(receivable.map((i) => [i.counterpartyKind, i.signedMinor])).toEqual([['CUSTOMER', 48000]]);

        const bytes = bill();
        const first = await captureErpSupplierBill(clerk, { bookId, supplierId, commandId: cmd(), mimeType: 'text/plain', bytes });
        const second = await captureErpSupplierBill(controller, { bookId, supplierId, commandId: cmd(), mimeType: 'text/plain', bytes });
        expect(second).toMatchObject({ bill: { id: first.bill.id }, replayed: true, sameFile: true });
        const approved = await approveErpSupplierBill(controller, first.bill.id, approval('0000005001'));
        const billPosted = await postErpSupplierBill(clerk, approved.id, { ...BILL_POSTING, expectedVersion: approved.version });
        expect(await sumsOf(billingOf(billPosted))).toEqual({ 602: 10000, 4531: 2000, 401: -12000 });
        const payables = await prisma.erpOpenItem.findMany({ where: { tenantId: w.T1, bookId, supplierId, counterpartyKind: 'SUPPLIER' } });
        expect(payables.map((p) => p.signedMinor)).toEqual([-12000]);
    });
});

describe('the challenge: an issued number is reused', () => {
    test('issuance raced from three sessions on one source gives one number; racing sources never share one', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const sessions = [clerk, await w.ctxOf(w.T1, 'owner'), await w.ctxOf(w.T1, 'controller')];
        const s = await source(clerk);
        const base = invoiceInput(s.id);
        const raced = await Promise.allSettled(Array.from({ length: 9 }, (_, i) =>
            issueErpSalesInvoice(sessions[i % 3], { ...base, commandId: i < 3 ? base.commandId : cmd() })));
        const ok = raced.filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof issueErpSalesInvoice>>> => r.status === 'fulfilled');
        expect(ok).toHaveLength(9);
        expect(new Set(ok.map((r) => r.value.id)).size).toBe(1);
        expect(new Set(ok.map((r) => r.value.documentNumber)).size).toBe(1);
        expect(ok.filter((r) => !r.value.replayed)).toHaveLength(1);
        expect(await prisma.erpSalesDocument.count({ where: { tenantId: w.T1, routedSourceId: s.id } })).toBe(1);
        expect(await reasonOf(issueErpSalesInvoice(clerk, { ...base, commandId: cmd(), issueDay: '2026-02-11' }))).toBe('ERP_SALES_SOURCE_ISSUED');

        const sources = await Promise.all(Array.from({ length: 6 }, () => source(clerk)));
        const many = await Promise.all(sources.map((src, i) => issueErpSalesInvoice(sessions[i % 3], invoiceInput(src.id))));
        expect(new Set(many.map((d) => d.documentNumber)).size).toBe(6);
        const numbers = await numbersIn(bookId);
        expect(new Set(numbers).size).toBe(numbers.length);
        expect(numbers).toEqual(numbers.map((_, i) => numbers[0] + i));
    });

    test('a commit lost before it lands, or a rendering interrupted, takes no number; the retry from a new session does', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const before = await numbersIn(bookId);
        const next = before[before.length - 1] + 1;

        const s1 = await source(clerk);
        const input = invoiceInput(s1.id);
        crash.onAction = 'ERP_SALES_DOCUMENT_ISSUED';
        await expect(issueErpSalesInvoice(clerk, input)).rejects.toThrow(/simulated worker crash/);
        expect(await prisma.erpSalesDocument.count({ where: { tenantId: w.T1, routedSourceId: s1.id } })).toBe(0);
        // The retry, from a new session under the same command, takes the number nobody kept.
        const owner = await w.ctxOf(w.T1, 'owner');
        const issued = await issueErpSalesInvoice(owner, input);
        expect(Number(issued.documentNumber)).toBe(next);
        // The response is lost after this commit: a third session asks again and is answered with it.
        const controller = await w.ctxOf(w.T1, 'controller');
        expect(await issueErpSalesInvoice(controller, input)).toMatchObject({ id: issued.id, documentNumber: issued.documentNumber, replayed: true });

        // A rendering interrupted inside issuance rolls the number back with it.
        const s2 = await source(clerk);
        interrupt.render = true;
        await expect(issueErpSalesInvoice(clerk, invoiceInput(s2.id))).rejects.toThrow(/renderer interruption/);
        interrupt.render = false;
        expect(await prisma.erpSalesDocument.count({ where: { tenantId: w.T1, routedSourceId: s2.id } })).toBe(0);
        const after = await issueErpSalesInvoice(clerk, invoiceInput(s2.id));
        expect(Number(after.documentNumber)).toBe(next + 1);

        // A later rendering interrupted, then retried from a new session: the same artifact, one revision.
        const first = await renderErpSalesDocument(clerk, issued.id);
        interrupt.render = true;
        await expect(renderErpSalesDocument(owner, issued.id)).rejects.toThrow(/renderer interruption/);
        interrupt.render = false;
        const again = await renderErpSalesDocument(controller, issued.id);
        expect(again).toMatchObject({ documentNumber: issued.documentNumber, sha256: first.sha256, revision: 1 });
        const row = await prisma.erpSalesDocument.findUniqueOrThrow({ where: { id: issued.id } });
        expect(row).toMatchObject({ artifactRevision: 1, artifactSha256: first.sha256, version: 1 });

        // Through the document route, as an API client, the same bytes.
        const viaRoute = await call(salesDocRoute.GET, 'GET', `/api/t/${w.T1}/erp/sales-documents/${issued.id}/document`, w.T1, undefined, { documentId: issued.id });
        expect(viaRoute.status).toBe(200);
        expect(viaRoute.json).toMatchObject({ sha256: first.sha256, documentNumber: issued.documentNumber });
    });

    test('a posting interrupted before its stamp, retried from new sessions, leaves one journal, one open item and one reminder', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const owner = await w.ctxOf(w.T1, 'owner');
        const controller = await w.ctxOf(w.T1, 'controller');
        const doc = await issueErpSalesInvoice(clerk, invoiceInput((await source(clerk)).id));
        const body = { ...SALES, expectedVersion: doc.version };
        crash.onAction = 'ERP_SALES_DOCUMENT_POSTED';
        await expect(postErpSalesDocument(clerk, doc.id, body)).rejects.toThrow(/simulated worker crash/);
        const done = await postErpSalesDocument(owner, doc.id, body);
        const replay = await postErpSalesDocument(controller, doc.id, { ...body, expectedVersion: (await getErpSalesDocument(controller, doc.id)).version });
        expect(billingOf(replay)).toBe(billingOf(done));
        expect(await prisma.erpSourceEvent.count({ where: { tenantId: w.T1, sourceId: doc.id } })).toBe(1);
        expect(await prisma.erpJournal.count({ where: { tenantId: w.T1, id: billingOf(done) } })).toBe(1);
        const items = await prisma.erpOpenItem.findMany({ where: { tenantId: w.T1, journalId: billingOf(done) } });
        expect(items).toHaveLength(1);
        expect(await prisma.erpSalesDocument.findUniqueOrThrow({ where: { id: doc.id } })).toMatchObject({ documentNumber: doc.documentNumber, artifactRevision: 1 });

        // Reminders asked by two sessions at once, then again: one row per stage, one message.
        clearTestSink();
        await Promise.all([readAndSendReminders(clerk, bookId, { asOfDay: '2026-05-02' }), readAndSendReminders(owner, bookId, { asOfDay: '2026-05-02' })]);
        await readAndSendReminders(controller, bookId, { asOfDay: '2026-05-03' });
        const reminders = await prisma.erpDueReminder.findMany({ where: { tenantId: w.T1, openItemId: items[0].id } });
        expect(reminders).toHaveLength(1);
        expect(testSinkMessages().filter((m) => m.documentRef === doc.documentNumber)).toHaveLength(1);
        // Handed to the channel once, not twice and forgiven by a keyed sink: a real channel would send both.
        expect(testSinkAttempts(reminders[0].id)).toBe(1);
        expect(ERP_REMINDER_DELIVERY_ACTIVE).toBe(false);
    });

    test('a reminder queued before a payment, a dispute or a part credit is withdrawn, never sent stating what is no longer owed; a changed amount is read and sent anew', async () => {
        const book = await openBook('REMIND', '200000403');
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const owner = await w.ctxOf(w.T1, 'owner');
        const posted: Array<{ id: string; number: string; item: string }> = [];
        for (let n = 0; n < 4; n++) {
            const inv = await issueErpSalesInvoice(clerk, invoiceInput((await source(clerk, book)).id));
            const p = await postErpSalesDocument(clerk, inv.id, { ...SALES, expectedVersion: inv.version });
            const [item] = await prisma.erpOpenItem.findMany({ where: { tenantId: w.T1, journalId: billingOf(p) } });
            posted.push({ id: inv.id, number: inv.documentNumber as string, item: item.id });
        }
        const [settled, disputed, reduced, untouched] = posted;

        // The run queues four overdue reminders and the channel fails before any is sent.
        clearTestSink();
        mockSink.failNext = true;
        await expect(readAndSendReminders(clerk, book, { asOfDay: '2026-05-02' })).rejects.toThrow(/simulated channel outage/);
        const queued = await prisma.erpDueReminder.findMany({ where: { tenantId: w.T1, bookId: book } });
        expect(queued.map((r) => [r.deliveryStatus, r.outstandingMinor])).toEqual(Array(4).fill(['QUEUED', 48000]));

        // Before the next run: one invoice is credited in full, one disputed, one credited in part.
        const credit = async (invoiceId: string, lines: typeof FOUR_UNITS, item: string, amount: string) => {
            const note = await issueErpSalesNote(clerk, invoiceId, {
                commandId: cmd(), kind: 'CREDIT_NOTE', lines, noteReason: 'RETURN', taxPointDay: '2026-04-20', issueDay: '2026-04-20',
                paymentChannel: 'BANK_TRANSFER',
            } as Parameters<typeof issueErpSalesNote>[2]);
            const np = await postErpSalesDocument(clerk, note.id, { ...SALES, expectedVersion: note.version });
            const [noteItem] = await prisma.erpOpenItem.findMany({ where: { tenantId: w.T1, journalId: billingOf(np) } });
            await allocateErpOpenItems(clerk, book, { debitItemId: item, creditItemId: noteItem.id, amount, allocationDay: '2026-04-20', commandId: cmd() });
        };
        await credit(settled.id, FOUR_UNITS, settled.item, '480.00');
        await raiseErpOpenItemDispute(clerk, disputed.item, { amount: '100.00', disputeCode: 'PRICE', commandId: cmd() });
        await credit(reduced.id, FOUR_UNITS.slice(0, 1), reduced.item, '120.00');

        const run = await readAndSendReminders(owner, book, { asOfDay: '2026-05-02' });
        expect(run).toMatchObject({ written: 0, sent: 1, withdrawn: 3, changed: 1 });
        // The changed amount is due again at the same stage, for somebody to read before it goes.
        expect(await readAndSendReminders(owner, book, { asOfDay: '2026-05-02' })).toMatchObject({ written: 1, sent: 1, withdrawn: 0 });
        const rows = await prisma.erpDueReminder.findMany({ where: { tenantId: w.T1, bookId: book }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
        const byItem = new Map(rows.slice(0, 4).map((r) => [r.openItemId, r]));
        // The changed amount alone is replaced: another reminder at the same stage states what is owed now.
        expect(rows.slice(4)).toEqual([expect.objectContaining({
            openItemId: reduced.item, reminderStage: byItem.get(reduced.item)!.reminderStage, outstandingMinor: 36000, deliveryStatus: 'SENT', withdrawnReason: null,
        })]);
        expect(byItem.get(settled.item)).toMatchObject({ deliveryStatus: 'WITHDRAWN', withdrawnReason: 'SETTLED', deliveryRef: null });
        expect(byItem.get(disputed.item)).toMatchObject({ deliveryStatus: 'WITHDRAWN', withdrawnReason: 'DISPUTED', deliveryRef: null });
        expect(byItem.get(reduced.item)).toMatchObject({ deliveryStatus: 'WITHDRAWN', withdrawnReason: 'AMOUNT_CHANGED', deliveryRef: null });
        expect(byItem.get(untouched.item)).toMatchObject({ deliveryStatus: 'SENT' });
        const told = () => testSinkMessages().filter((m) => posted.some((p) => p.number === m.documentRef));
        expect(told().map((m) => [m.documentRef, m.outstandingMinor])).toEqual([[untouched.number, 48000], [reduced.number, 36000]]);
        // A second run that day sends nothing again, and one stage still holds one live reminder.
        expect(await readAndSendReminders(owner, book, { asOfDay: '2026-05-02' })).toMatchObject({ written: 0, sent: 0, withdrawn: 0, changed: 0 });
        const live = rows[4];
        await expect(prisma.erpDueReminder.create({
            data: {
                tenantId: live.tenantId, bookId: live.bookId, openItemId: live.openItemId, reminderStage: live.reminderStage, dueDay: live.dueDay,
                outstandingMinor: 36000, currency: live.currency, customerId: live.customerId, channel: live.channel, asOfDay: live.asOfDay,
            },
        })).rejects.toThrow(/Unique constraint/);

        // A withdrawn reminder never changes; the next stage states what is owed then.
        await expect(prisma.erpDueReminder.update({ where: { id: byItem.get(settled.item)!.id }, data: { deliveryStatus: 'SENT', deliveryRef: 'x', deliveredAt: new Date(), withdrawnReason: null, withdrawnAt: null } }))
            .rejects.toThrow(/ERP_REMINDER_FIXED/);
        await readAndSendReminders(owner, book, { asOfDay: '2026-06-01' });
        expect(told().map((m) => [m.documentRef, m.outstandingMinor]).sort()).toEqual([[reduced.number, 36000], [reduced.number, 36000], [untouched.number, 48000], [untouched.number, 48000]].sort());
    });

    test('a differently scanned copy of a bill already posted is flagged, kept and refused; the payable stays one', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const controller = await w.ctxOf(w.T1, 'controller');
        const first = await captureErpSupplierBill(clerk, { bookId, supplierId, commandId: cmd(), mimeType: 'text/plain', bytes: bill({ NUMBER: '0000005002 @9900' }) });
        const approved = await approveErpSupplierBill(controller, first.bill.id, approval('0000005002'));
        const posted = await postErpSupplierBill(clerk, approved.id, { ...BILL_POSTING, expectedVersion: approved.version });

        // Another scan: the number without its zeros, other noise, other bytes, from another session.
        const rescan = await captureErpSupplierBill(controller, {
            bookId, supplierId, commandId: cmd(), mimeType: 'text/plain', bytes: bill({ NUMBER: '5002 @8800', TOTAL: '120.00 @9100' }, 'SCANNED: second copy'),
        });
        expect(rescan.bill.id).not.toBe(first.bill.id);
        expect(rescan.bill.fileSha256).not.toBe(first.bill.fileSha256);
        expect(rescan.bill.captureFlags).toContain('DUPLICATE_NUMBER');
        expect(rescan.bill.duplicateOfBillId).toBe(first.bill.id);
        const owner = await w.ctxOf(w.T1, 'owner');
        expect(await reasonOf(approveErpSupplierBill(owner, rescan.bill.id, approval('5002', { acknowledgedFlags: ['DUPLICATE_NUMBER'] })))).toBe('ERP_BILL_DUPLICATE');
        expect(await reasonOf(postErpSupplierBill(clerk, rescan.bill.id, { ...BILL_POSTING, expectedVersion: 1 }))).toBe('ERP_BILL_STATE');
        await rejectErpSupplierBill(clerk, rescan.bill.id, { expectedVersion: 1, rejectCode: 'DUPLICATE' });

        // The evidence is kept: both bills, both originals, and the audit of each step.
        const rows = await prisma.erpSupplierBill.findMany({ where: { tenantId: w.T1, id: { in: [first.bill.id, rescan.bill.id] } }, select: { status: true, fileRecordId: true } });
        expect(rows.map((r) => r.status).sort()).toEqual(['APPROVED', 'REJECTED']);
        expect(await prisma.fileRecord.count({ where: { id: { in: rows.map((r) => r.fileRecordId) } } })).toBe(2);
        expect((await readErpSupplierBillFile(clerk, rescan.bill.id)).sha256).toBe(rescan.bill.fileSha256);
        const audit = await prisma.auditLog.findMany({ where: { tenantId: w.T1, entityId: rescan.bill.id }, select: { action: true } });
        expect(audit.map((a) => a.action).filter((a) => a.startsWith('ERP_')).sort()).toEqual(['ERP_SUPPLIER_BILL_CAPTURED', 'ERP_SUPPLIER_BILL_REJECTED']);
        const payables = await prisma.erpOpenItem.findMany({ where: { tenantId: w.T1, bookId, documentRef: { contains: '5002' } } });
        expect(payables.map((p) => [p.journalId, p.signedMinor])).toEqual([[billingOf(posted), -12000]]);
    });
});

describe('periods, misreads and corrections', () => {
    test('a credit note across a closed period posts in its own period and leaves the closed one as it was', async () => {
        const cross = await openBook('CROSS', '200000402');
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const owner = await w.ctxOf(w.T1, 'owner');
        const inv = await issueErpSalesInvoice(clerk, invoiceInput((await source(clerk, cross)).id));
        const posted = await postErpSalesDocument(clerk, inv.id, { ...SALES, expectedVersion: inv.version });
        for (const code of ['2026-01', '2026-02']) {
            const p = (await getErpBook(owner, cross)).periods.find((x) => x.periodCode === code)!;
            await lockPeriodForTest(prisma, p.id, owner.userId as string);
        }
        const closedTb = await getErpTrialBalance(owner, cross, { from: '2026-02', to: '2026-02' });

        const note = (over: Record<string, unknown> = {}) => issueErpSalesNote(clerk, inv.id, {
            commandId: cmd(), kind: 'CREDIT_NOTE', lines: [{ label: 'Return', netMinor: 10000, vatRateBp: 2000 }], noteReason: 'RETURN',
            taxPointDay: '2026-03-05', issueDay: '2026-03-05', paymentChannel: 'BANK_TRANSFER', ...over,
        } as Parameters<typeof issueErpSalesNote>[2]);
        // A note dated into the closed month is refused; one in March is issued.
        expect(await reasonOf(note({ taxPointDay: '2026-02-20', issueDay: '2026-02-20' }))).toBe('ERP_PERIOD_CLOSED');
        const credit = await note();
        expect(credit).toMatchObject({ status: 'ISSUED', relatesToDocumentId: inv.id, grossMinor: 12000 });
        const creditPosted = await postErpSalesDocument(clerk, credit.id, { ...SALES, expectedVersion: credit.version });
        expect(await sumsOf(billingOf(creditPosted))).toEqual({ 411: -12000, 703: 10000, 4532: 2000 });
        const journal = await prisma.erpJournal.findUniqueOrThrow({ where: { id: billingOf(creditPosted) }, select: { period: { select: { periodCode: true } } } });
        expect(journal.period.periodCode).toBe('2026-03');
        expect(await getErpTrialBalance(owner, cross, { from: '2026-02', to: '2026-02' })).toEqual(closedTb);
        // The invoice keeps its number and is corrected by the note, never voided.
        const current = await getErpSalesDocument(clerk, inv.id);
        expect(await reasonOf(voidErpSalesDocument(clerk, inv.id, { expectedVersion: current.version, voidCode: 'ISSUED_IN_ERROR' }))).toBe('ERP_SALES_CORRECT_BY_NOTE');

        // The note settles part of the receivable: €360 left, aged from the invoice's due day.
        const [invItem] = await prisma.erpOpenItem.findMany({ where: { tenantId: w.T1, journalId: billingOf(posted) } });
        const [noteItem] = await prisma.erpOpenItem.findMany({ where: { tenantId: w.T1, journalId: billingOf(creditPosted) } });
        await allocateErpOpenItems(clerk, cross, { debitItemId: invItem.id, creditItemId: noteItem.id, amount: '120.00', allocationDay: '2026-03-05', commandId: cmd() });
        const aging = await getErpAging(clerk, cross, { counterparty: 'CUSTOMER', asOfDay: '2026-05-15' });
        expect(aging.totals).toEqual([expect.objectContaining({ currency: 'EUR', total: '360.00' })]);
        expect(aging.totals[0].buckets).toMatchObject({ DAYS_1_30: '360.00', UNAPPLIED_CREDIT: '0.00' });
        expect((await getErpSubledgerReconciliation(owner, cross)).agrees).toBe(true);
    });

    test('a misread decimal and a misread bank account reach the ledger only as corrected', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const controller = await w.ctxOf(w.T1, 'controller');
        const misreadIban = IBAN.slice(0, -1) + (IBAN.endsWith('9') ? '8' : '9');
        const captured = await captureErpSupplierBill(clerk, {
            bookId, supplierId, commandId: cmd(), mimeType: 'text/plain',
            bytes: bill({ NUMBER: '0000005003 @9900', TOTAL: '1200.00 @9100', IBAN: `${misreadIban} @9200` }),
        });
        expect([...captured.bill.captureFlags].sort()).toEqual(['IBAN_INVALID', 'TOTALS_MISMATCH']);
        const flags = ['IBAN_INVALID', 'TOTALS_MISMATCH'];
        // Neither misreading is accepted, even acknowledged; nor is a review that skips a flag.
        expect(await reasonOf(approveErpSupplierBill(controller, captured.bill.id, approval('0000005003', { total: '1200.00', acknowledgedFlags: flags })))).toBe('ERP_BILL_TOTALS_MISMATCH');
        expect(await reasonOf(approveErpSupplierBill(controller, captured.bill.id, approval('0000005003', { iban: misreadIban, acknowledgedFlags: flags })))).toBe('ERP_BILL_IBAN_INVALID');
        expect(await reasonOf(approveErpSupplierBill(controller, captured.bill.id, approval('0000005003', { acknowledgedFlags: ['IBAN_INVALID'] })))).toBe('ERP_BILL_FLAGS_UNACKNOWLEDGED');
        expect(await reasonOf(postErpSupplierBill(clerk, captured.bill.id, { ...BILL_POSTING, expectedVersion: 1 }))).toBe('ERP_BILL_STATE');
        const fixed = await approveErpSupplierBill(controller, captured.bill.id, approval('0000005003', { acknowledgedFlags: flags }));
        expect([...fixed.correctedFields].sort()).toEqual(['iban', 'total']);
        const posted = await postErpSupplierBill(clerk, fixed.id, { ...BILL_POSTING, expectedVersion: fixed.version });
        expect(await sumsOf(billingOf(posted))).toEqual({ 602: 10000, 4531: 2000, 401: -12000 });
    });
});

describe('boundaries', () => {
    test('with ERP alone the routes answer and CRM, GRC and search do not; a key never issues; a workspace without ERP reaches nothing', async () => {
        const on = (url: string) => `/api/t/${w.T1}${url}`;
        expect((await call(salesRoute.GET, 'GET', on(`/erp/sales-documents?bookId=${bookId}`), w.T1)).status).toBe(200);
        expect((await call(billsRoute.GET, 'GET', on(`/erp/supplier-bills?bookId=${bookId}`), w.T1)).status).toBe(200);
        expect((await call(agingRoute.GET, 'GET', on(`/erp/books/${bookId}/aging?counterparty=CUSTOMER`), w.T1, undefined, { bookId })).status).toBe(200);
        expect((await call(accountsRoute.GET, 'GET', on('/crm/accounts'), w.T1)).status).toBe(404);
        expect([403, 404]).toContain((await call(controlsRoute.GET, 'GET', on('/controls'), w.T1)).status);
        const search = await call(searchRoute.GET, 'GET', on('/search?q=Findable'), w.T1);
        expect(search.status).toBe(200);
        expect((search.json as { hits: unknown[] }).hits).toEqual([]);

        // An API key holding every scope reads, and never issues, posts or sends.
        const s = await source(await w.ctxOf(w.T1, 'clerk'));
        const viaKey = await call(salesRoute.POST, 'POST', on('/erp/sales-documents'), w.T1, {
            ...invoiceInput(s.id), lines: [{ label: 'Service', netMinor: 10000, vatRateBp: 2000, quantity: '1', unit: 'pc', unitPrice: '100' }],
        });
        expect(viaKey).toMatchObject({ status: 403, reason: 'ERP_PERSON_REQUIRED' });
        expect((await call(remindersRoute.POST, 'POST', on(`/erp/books/${bookId}/due-reminders`), w.T1, { asOfDay: '2026-05-02', reminders: [] }, { bookId })).reason).toBe('ERP_PERSON_REQUIRED');
        expect(await prisma.erpSalesDocument.count({ where: { tenantId: w.T1, routedSourceId: s.id } })).toBe(0);

        // ERP off: the routes are not there, the usecases refuse, and ERP declares no job or search,
        // and no export of these documents: each one it has is named below.
        const off = (url: string) => `/api/t/${w.T3}${url}`;
        expect((await call(salesRoute.GET, 'GET', off('/erp/sales-documents'), w.T3)).status).toBe(404);
        expect((await call(billsRoute.GET, 'GET', off('/erp/supplier-bills'), w.T3)).status).toBe(404);
        expect((await call(agingRoute.GET, 'GET', off(`/erp/books/${bookId}/aging?counterparty=CUSTOMER`), w.T3, undefined, { bookId })).status).toBe(404);
        const owner3 = await w.ctxOf(w.T3, 'owner3');
        expect(await reasonOf(listErpSalesDocuments(owner3))).toMatch(/MODULE_NOT_GRANTED|MODULE_NOT_HELD/);
        expect(await reasonOf(readAndSendReminders(owner3, bookId, { asOfDay: '2026-05-02' }))).toMatch(/MODULE_NOT_GRANTED|MODULE_NOT_HELD/);
        // One answers a CRM invoice request, P27's two watchers read and open a task: none issues or sends.
        expect(ERP_MANIFEST.jobs).toEqual(['erp-crm-request-answer', 'erp-unconfirmed-effect-watch', 'erp-authority-check']);
        // The palette's search reads items, orders, accounts and assets alone (tests/unit/erp/search-reads.test.ts).
        expect(ERP_MANIFEST.search).toEqual(['erp.search.quick']);
        expect(ERP_MANIFEST.apis.filter((a) => /export|download|csv/i.test(a))).toEqual([
            'erp/books/[bookId]/assets/export',
            // The versioned stock files for an auditor (P26.3).
            'erp/books/[bookId]/stock-costing/exports',
            // The year's list of papers for НОИ, and the overtime book (P32): neither holds these documents.
            'erp/hr/benefits/log/export',
            'erp/hr/payroll/overtime-book/export',
            'erp/stock-costing/exports/[exportId]',
            'erp/stock-costing/exports/[exportId]/approve',
            'erp/stock-costing/exports/[exportId]/files/[fileKind]',
            'erp/stock-costing/exports/[exportId]/parts',
            'erp/stock-costing/exports/[exportId]/reject',
            'erp/stock-costing/exports/[exportId]/withdraw',
        ]);
        // Another workspace sees nothing of these books.
        const owner2 = await w.ctxOf(w.T2, 'owner2');
        expect(await reasonOf(getErpAging(owner2, bookId, { counterparty: 'CUSTOMER' }))).toBe('status-404');
    });

    test('a demoted member is refused at the next call and still reads', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const s = await source(clerk);
        await prisma.tenantMembership.updateMany({ where: { tenantId: w.T1, userId: w.user.clerk }, data: { role: 'READER' } });
        try {
            const demoted = await w.ctxOf(w.T1, 'clerk');
            expect(await reasonOf(issueErpSalesInvoice(demoted, invoiceInput(s.id)))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
            expect(await reasonOf(readAndSendReminders(demoted, bookId, { asOfDay: '2026-05-02' }))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
            expect((await listErpSalesDocuments(demoted, { bookId })).items.length).toBeGreaterThan(0);
        } finally {
            await prisma.tenantMembership.updateMany({ where: { tenantId: w.T1, userId: w.user.clerk }, data: { role: 'EDITOR' } });
        }
    });
});

describe('recovery', () => {
    test('issuance and OCR approval stopped: numbers, originals and receivables kept; pending entries posted; a linked note corrects after resume', async () => {
        const clerk = await w.ctxOf(w.T1, 'clerk');
        const controller = await w.ctxOf(w.T1, 'controller');
        const owner = await w.ctxOf(w.T1, 'owner');
        const pending = await issueErpSalesInvoice(clerk, invoiceInput((await source(clerk)).id));
        const waiting = await captureErpSupplierBill(clerk, { bookId, supplierId, commandId: cmd(), mimeType: 'text/plain', bytes: bill({ NUMBER: '0000005004 @9900' }) });
        const numbers = await numbersIn(bookId);
        const items = await prisma.erpOpenItem.count({ where: { tenantId: w.T1, bookId } });

        brakes.issuance = false;
        brakes.intake = false;
        expect(await reasonOf(issueErpSalesInvoice(clerk, invoiceInput((await source(clerk)).id)))).toBe('ERP_ISSUANCE_PAUSED');
        expect(await reasonOf(voidErpSalesDocument(clerk, pending.id, { expectedVersion: pending.version, voidCode: 'ISSUED_IN_ERROR' }))).toBe('ERP_ISSUANCE_PAUSED');
        expect(await reasonOf(captureErpSupplierBill(clerk, { bookId, supplierId, commandId: cmd(), mimeType: 'text/plain', bytes: bill({ NUMBER: '0000005005 @9900' }) }))).toBe('ERP_BILL_INTAKE_PAUSED');
        expect(await reasonOf(approveErpSupplierBill(controller, waiting.bill.id, approval('0000005004')))).toBe('ERP_BILL_INTAKE_PAUSED');
        // What was issued and captured stays: numbers, renderings, originals, receivables.
        expect(await numbersIn(bookId)).toEqual(numbers);
        expect((await renderErpSalesDocument(clerk, pending.id)).documentNumber).toBe(pending.documentNumber);
        expect((await readErpSupplierBillFile(clerk, waiting.bill.id)).sha256).toBe(waiting.bill.fileSha256);
        expect(await prisma.erpOpenItem.count({ where: { tenantId: w.T1, bookId } })).toBe(items);
        // Pending entries are reconciled: the issued document posts while issuance is stopped.
        const posted = await postErpSalesDocument(clerk, pending.id, { ...SALES, expectedVersion: pending.version });
        expect((await getErpSubledgerReconciliation(owner, bookId)).agrees).toBe(true);

        brakes.issuance = true;
        brakes.intake = true;
        const credit = await issueErpSalesNote(clerk, pending.id, {
            commandId: cmd(), kind: 'CREDIT_NOTE', lines: [{ label: 'Return', netMinor: 10000, vatRateBp: 2000 }], noteReason: 'ERROR_CORRECTION',
            taxPointDay: '2026-03-02', issueDay: '2026-03-02', paymentChannel: 'BANK_TRANSFER',
        });
        expect(credit).toMatchObject({ status: 'ISSUED', relatesToDocumentId: pending.id });
        await postErpSalesDocument(clerk, credit.id, { ...SALES, expectedVersion: credit.version });
        expect(await prisma.erpSalesDocument.findUniqueOrThrow({ where: { id: pending.id } })).toMatchObject({ status: 'ISSUED', documentNumber: pending.documentNumber });
        expect(await prisma.erpJournal.count({ where: { tenantId: w.T1, id: billingOf(posted), status: 'POSTED' } })).toBe(1);
        expect((await getErpSubledgerReconciliation(owner, bookId)).agrees).toBe(true);
    });
});

describe('НАП: payment, shop and outlet are classified before a number is given', () => {
    test('a credit transfer and a licensed postal transfer issue; cash, card, a card refund and an unclassified sale are held; no live service', async () => {
        const fetchSpy = jest.spyOn(globalThis, 'fetch');
        try {
            const clerk = await w.ctxOf(w.T1, 'clerk');
            const issue = async (over: Record<string, unknown>) => issueErpSalesInvoice(clerk, invoiceInput((await source(clerk)).id, over));
            expect(await issue({ paymentChannel: 'BANK_TRANSFER' })).toMatchObject({ status: 'ISSUED', fiscalTreatment: 'NO_RECEIPT', holdCode: null });
            expect(await issue({ paymentChannel: 'LICENSED_POSTAL_TRANSFER' })).toMatchObject({ status: 'ISSUED', fiscalTreatment: 'NO_RECEIPT' });
            const cash = await issue({ paymentChannel: 'CASH', outletRef: 'shop-1' });
            expect(cash).toMatchObject({ status: 'HELD', fiscalTreatment: 'FISCAL_RECEIPT', holdCode: 'FISCAL_RECEIPT_CHANNEL_OFF', documentNumber: null });
            expect(await issue({ paymentChannel: 'CASH' })).toMatchObject({ status: 'HELD', holdCode: 'OUTLET_UNCLASSIFIED', documentNumber: null });
            expect(await issue({ paymentChannel: 'CARD', outletRef: 'shop-1' })).toMatchObject({ status: 'HELD', holdCode: 'FISCAL_RECEIPT_CHANNEL_OFF', documentNumber: null });
            expect(await issue({ paymentChannel: 'NOT_CLASSIFIED' })).toMatchObject({ status: 'HELD', fiscalTreatment: 'NOT_CLASSIFIED', holdCode: 'PAYMENT_UNCLASSIFIED', documentNumber: null });
            const sold = await issue({ paymentChannel: 'BANK_TRANSFER' });
            const refund = await issueErpSalesNote(clerk, sold.id, {
                commandId: cmd(), kind: 'CREDIT_NOTE', lines: [{ label: 'Refund', netMinor: 1000, vatRateBp: 2000 }], noteReason: 'RETURN',
                taxPointDay: '2026-02-12', issueDay: '2026-02-12', paymentChannel: 'CARD', outletRef: 'shop-1',
            });
            expect(refund).toMatchObject({ status: 'HELD', fiscalTreatment: 'STORNO_RECEIPT', holdCode: 'FISCAL_RECEIPT_CHANNEL_OFF', documentNumber: null });
            // A held document has no rendering and posts nothing.
            expect(await reasonOf(renderErpSalesDocument(clerk, cash.id))).toBe('ERP_SALES_DOCUMENT_STATE');
            expect(await reasonOf(postErpSalesDocument(clerk, cash.id, { ...SALES, expectedVersion: cash.version }))).not.toBe('resolved');
            expect(await prisma.erpSourceEvent.count({ where: { tenantId: w.T1, sourceId: { in: [cash.id, refund.id] } } })).toBe(0);
            expect(fetchSpy).not.toHaveBeenCalled();
        } finally {
            fetchSpy.mockRestore();
        }
        // No ERP server code reaches the fiscal device service or asks for
        // signing credentials. A screen may call its own API: CRM's rule.
        const erpFiles = repoRelativeFiles().filter((f) => /^src\/(app-layer\/usecases\/erp|lib\/erp)\//.test(f) && /\.(ts|tsx)$/.test(f));
        expect(erpFiles.length).toBeGreaterThan(20);
        for (const f of erpFiles) {
            const text = fs.readFileSync(path.join(process.cwd(), f), 'utf8');
            const browserSide = text.includes("'use client'") || /-ui\.ts$/.test(f);
            // An XML namespace is a name at www.w3.org, never an address the code reads.
            expect({ f, net: !browserSide && /\bfetch\(|https?:\/\/(?!localhost|www\.w3\.org\/)/.test(withoutNamedAddresses(f, text)) }).toEqual({ f, net: false });
        }
    });
});
