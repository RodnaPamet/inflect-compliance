/**
 * Posting issued sales documents and approved supplier bills to the general
 * ledger (Inflect Business P16.3a).
 *
 * The journals are written by P15's posting service (`postErpSourceEvent`),
 * one per effect, under event ids derived from the document: a retry, from
 * this session or another, answers with the journals already written and
 * never posts twice; asking again with other accounts is 409
 * `ERP_SOURCE_PAYLOAD_CHANGED`. The billing journal keeps the receivable or
 * payable control account (an open item per counterparty) and the VAT
 * control account; a recognition on another day is its own journal.
 *
 * Each journal is written under the book's lock with the document asked
 * again there, so a document voided meanwhile never gains one, and a void
 * refuses a document that has one. The document gains its billing journal
 * last; a posting interrupted before that is completed by asking again
 * (the journals replay and the document is stamped). A journal touching a
 * restricted account stays a draft for a second person, as P15 decides.
 *
 * A bill's posting is also where its purchase order is asked about: a match
 * that waits for a review holds it (P25.3b), and so does an open order of its
 * supplier that nobody compared it with (P25.3f). Neither writes anything.
 *
 * A person posts (`erp.accounting_manage`): an API key, an agent or a job is
 * refused. The posting brake (`ERP_POSTING_ACTIVE`) stops new journals;
 * replays and reads continue.
 *
 * @module usecases/erp/document-posting
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent, type AuditEventDetails } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay, isCalendarDay } from '@/lib/erp/books';
import { ERP_BILL_MATCH_HOLDS } from '@/lib/erp/bill-match';
import { isRateText, normaliseAccountCode } from '@/lib/erp/ledger';
import { euroPerUnit, saleInEuro, type SaleLine } from '@/lib/erp/pricing';
import {
    billPostingPlan,
    salesPostingPlan,
    type ErpPostingEffect,
    type PlannedPosting,
} from '@/lib/erp/document-posting';
import { assertBillNeedsNoMatch } from './bill-order-needs';
import { postErpSourceEvent } from './journals';
import { ERP_SALES_SOURCE_SYSTEM, getErpSalesDocument } from './sales-documents';
import { getErpSupplierBill } from './supplier-bills';
import { assertErpPerson, erpStaleVersion, isErpRecordId } from './policy';
import { lockErpBook } from './book-lock';

/** The source system a supplier bill's journal is posted under. */
export const ERP_BILLS_SOURCE_SYSTEM = 'ERP_BILLS';

type ControlRole = 'RECEIVABLE' | 'PAYABLE' | 'VAT' | 'NONE';

export interface ErpSalesPostingInput {
    expectedVersion: number;
    receivableAccount: string;
    revenueAccount: string;
    /** Output tax; required when the document carries VAT. */
    vatAccount?: string | null;
    /** Accrued or deferred revenue, or advances received. */
    accrualAccount?: string | null;
    /** When the revenue is earned; defaults to the tax point. */
    recognitionDay?: string;
    /** Period-currency units per document-currency unit, when they differ. */
    rate?: string;
}

export interface ErpBillPostingInput {
    expectedVersion: number;
    payableAccount: string;
    /** Recoverable input tax; required when the tax is recovered. */
    vatAccount?: string | null;
    /** Whether the input tax is recovered (default) or joins the expense. */
    vatRecoverable?: boolean;
    rate?: string;
}

function audit(event: string, details: Record<string, unknown>): AuditEventDetails {
    return { category: 'custom', event, ...details };
}

function cleanCode(field: string, raw: unknown): string {
    const code = normaliseAccountCode(raw);
    if (!code) throw badRequest('An account code is digits with up to two dotted parts.', { reason: 'ERP_FIELD_INVALID', field });
    return code;
}

function cleanRate(raw: unknown): string | undefined {
    if (raw === undefined || raw === null) return undefined;
    if (!isRateText(raw)) throw badRequest('A rate is positive decimal text with at most nine decimals.', { reason: 'ERP_FIELD_INVALID', field: 'rate' });
    return raw;
}

/** Each named account exists in the book and plays the role it is named for. */
async function assertAccountRoles(db: PrismaTx, ctx: RequestContext, bookId: string, wanted: ReadonlyArray<{ field: string; code: string; role: ControlRole }>) {
    const codes = [...new Set(wanted.map((w) => w.code))];
    const rows = await db.erpAccount.findMany({
        where: { tenantId: ctx.tenantId, bookId, code: { in: codes } },
        select: { code: true, controlKind: true },
        take: codes.length,
    });
    const byCode = new Map(rows.map((r) => [r.code, r.controlKind]));
    for (const w of wanted) {
        const kind = byCode.get(w.code);
        if (kind === undefined) {
            throw badRequest('That account is not in this book.', { reason: 'ERP_ACCOUNT_UNKNOWN', field: w.field, accountCode: w.code });
        }
        if (kind !== w.role) {
            throw new ConflictError('That account cannot take this part of the posting.', { reason: 'ERP_POSTING_ACCOUNT_ROLE', field: w.field, accountCode: w.code, expected: w.role });
        }
    }
}

function planRefused(reason: string): never {
    switch (reason) {
        case 'ERP_POSTING_VAT_ACCOUNT_MISSING':
            throw badRequest('Name the VAT account: the document carries tax.', { reason, field: 'vatAccount' });
        case 'ERP_POSTING_ACCRUAL_ACCOUNT_MISSING':
            throw badRequest('Name the accrual account: recognition and billing fall on different days, or it is an advance.', { reason, field: 'accrualAccount' });
        case 'ERP_POSTING_RECOGNITION_NOT_AN_INVOICE':
            throw badRequest('Only an invoice that is not an advance recognises revenue on another day.', { reason, field: 'recognitionDay' });
        default:
            throw new ConflictError('The document\'s totals do not add up; it cannot be posted.', { reason: 'ERP_POSTING_TOTALS' });
    }
}

interface PostedEffect {
    effectType: ErpPostingEffect;
    journalId: string;
    number: number | null;
    status: string;
    entryDate: string;
    replayed: boolean;
}

/** Writes each planned journal through P15, the precondition asked under the book's lock. */
async function postPlan(
    ctx: RequestContext,
    bookId: string,
    source: { system: string; documentType: string; sourceId: string; documentDate: string; memo: string },
    plan: readonly PlannedPosting[],
    precondition: (db: PrismaTx) => Promise<void>,
): Promise<PostedEffect[]> {
    const posted: PostedEffect[] = [];
    for (const p of plan) {
        const journal = await postErpSourceEvent(ctx, bookId, {
            eventId: `${source.system.toLowerCase()}:${source.sourceId}:${p.effectType.toLowerCase()}`,
            sourceSystem: source.system, documentType: source.documentType, sourceId: source.sourceId, revision: 1,
            effectType: p.effectType, subledger: p.subledger, alsoKeeps: p.alsoKeeps,
            entryDate: p.entryDate, documentDate: source.documentDate, memo: source.memo, lines: p.lines,
            precondition,
        });
        posted.push({ effectType: p.effectType, journalId: journal.id, number: journal.number, status: journal.status, entryDate: p.entryDate, replayed: journal.replayed });
    }
    return posted;
}

// ─── Sales documents ──────────────────────────────────────────────────────

export async function postErpSalesDocument(ctx: RequestContext, documentId: string, input: ErpSalesPostingInput) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpSalesDocument', documentId);
    if (!isErpRecordId(documentId)) throw notFound('Sales document not found.');
    const receivable = cleanCode('receivableAccount', input.receivableAccount);
    const revenue = cleanCode('revenueAccount', input.revenueAccount);
    const vat = input.vatAccount ? cleanCode('vatAccount', input.vatAccount) : null;
    const accrual = input.accrualAccount ? cleanCode('accrualAccount', input.accrualAccount) : null;
    if (accrual && accrual === revenue) {
        throw badRequest('The accrual account is not the revenue account.', { reason: 'ERP_FIELD_INVALID', field: 'accrualAccount' });
    }
    if (input.recognitionDay !== undefined && !isCalendarDay(input.recognitionDay)) {
        throw badRequest('A recognition day is YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field: 'recognitionDay' });
    }
    const rate = cleanRate(input.rate);

    const doc = await runInTenantContext(ctx, async (db) => {
        const d = await db.erpSalesDocument.findFirst({
            where: { id: documentId, tenantId: ctx.tenantId },
            select: {
                id: true, bookId: true, kind: true, status: true, advance: true, taxPointDay: true, issueDay: true, documentNumber: true,
                customerId: true, currency: true, netMinor: true, vatMinor: true, grossMinor: true, linesJson: true, eurRate: true, journalId: true, version: true,
            },
        });
        if (!d) throw notFound('Sales document not found.');
        const wanted: Array<{ field: string; code: string; role: ControlRole }> = [
            { field: 'receivableAccount', code: receivable, role: 'RECEIVABLE' },
            { field: 'revenueAccount', code: revenue, role: 'NONE' },
        ];
        if (vat) wanted.push({ field: 'vatAccount', code: vat, role: 'VAT' });
        if (accrual) wanted.push({ field: 'accrualAccount', code: accrual, role: 'NONE' });
        await assertAccountRoles(db, ctx, d.bookId, wanted);
        return d;
    });
    if (doc.status !== 'ISSUED' || !doc.documentNumber) {
        throw new ConflictError('Only an issued document is posted.', { reason: 'ERP_SALES_DOCUMENT_STATE' });
    }
    if (!doc.journalId && doc.version !== input.expectedVersion) {
        throw erpStaleVersion('sales document', await getErpSalesDocument(ctx, documentId));
    }
    const taxPointDay = dateAsDay(doc.taxPointDay);
    // A document that states its rate is booked at it: the buyer, the return and the books read one figure.
    const docRate = doc.eurRate ? euroPerUnit(doc.eurRate) : null;
    if (docRate && rate !== undefined && rate !== docRate) {
        throw badRequest('The document states its own rate, and is booked at it.', { reason: 'ERP_FIELD_INVALID', field: 'rate' });
    }
    const inEuro = doc.eurRate && docRate ? { vatMinor: saleInEuro(doc.linesJson as unknown as SaleLine[], doc.eurRate).vatMinor, rate: docRate } : undefined;
    const planned = salesPostingPlan(
        { kind: doc.kind, advance: doc.advance, taxPointDay, documentNumber: doc.documentNumber, customerId: doc.customerId, currency: doc.currency, netMinor: doc.netMinor, vatMinor: doc.vatMinor, grossMinor: doc.grossMinor, ...(inEuro ? { inEuro } : {}) },
        { receivable, revenue, vat, accrual },
        input.recognitionDay ?? taxPointDay,
        rate,
    );
    if ('refused' in planned) planRefused(planned.refused);

    const stillIssued = async (db: PrismaTx) => {
        const now = await db.erpSalesDocument.findFirst({ where: { id: doc.id, tenantId: ctx.tenantId }, select: { status: true } });
        if (now?.status !== 'ISSUED') throw new ConflictError('Only an issued document is posted.', { reason: 'ERP_SALES_DOCUMENT_STATE' });
    };
    const effects = await postPlan(
        ctx, doc.bookId,
        { system: ERP_SALES_SOURCE_SYSTEM, documentType: doc.kind, sourceId: doc.id, documentDate: dateAsDay(doc.issueDay), memo: `${doc.kind} ${doc.documentNumber}` },
        planned.plan, stillIssued,
    );
    const billing = effects.find((e) => e.effectType === 'BILLING') as PostedEffect;

    const stamped = await runInTenantContext(ctx, async (db) => {
        await lockErpBook(db, doc.bookId);
        const now = await db.erpSalesDocument.findFirst({ where: { id: doc.id, tenantId: ctx.tenantId }, select: { journalId: true, version: true } });
        if (!now) throw notFound('Sales document not found.');
        if (now.journalId) return false;
        const moved = await db.erpSalesDocument.updateMany({
            where: { id: doc.id, tenantId: ctx.tenantId, status: 'ISSUED', journalId: null, version: now.version },
            data: { journalId: billing.journalId, version: now.version + 1 },
        });
        if (moved.count !== 1) throw erpStaleVersion('sales document', { id: doc.id });
        await logEvent(db, ctx, {
            action: 'ERP_SALES_DOCUMENT_POSTED', entityType: 'ErpSalesDocument', entityId: doc.id,
            detailsJson: audit('erp_sales_document_posted', {
                bookId: doc.bookId, documentNumber: doc.documentNumber, kind: doc.kind,
                journals: effects.map((e) => ({ effectType: e.effectType, journalId: e.journalId, number: e.number, status: e.status })),
            }),
        });
        return true;
    });
    return { document: await getErpSalesDocument(ctx, documentId), journals: effects, replayed: !stamped };
}

// ─── Supplier bills ───────────────────────────────────────────────────────

/**
 * A bill matched to a purchase order posts only while no difference waits for
 * a second person (P25.3b, bill-matches.ts). Asked under the book's lock, which
 * a match takes too; the database holds the same.
 */
async function assertNoMatchHolds(db: PrismaTx, ctx: RequestContext, billId: string): Promise<void> {
    const held = await db.erpBillMatch.findFirst({
        where: { tenantId: ctx.tenantId, billId, live: true, state: { in: [...ERP_BILL_MATCH_HOLDS] } }, select: { id: true, state: true },
    });
    if (held) {
        throw new ConflictError('The bill differs from its purchase order. A second person accepts the match before it is posted.', {
            reason: 'ERP_BILL_MATCH_HOLDS', matchId: held.id, state: held.state,
        });
    }
}

/**
 * Nor while goods it was compared with have left the order since: a receipt
 * undone, or goods sent back, with less kept now than bills ask for (P25.H).
 * The match is made again on today's figures. One read in the database, which
 * asks it again when the journal is written.
 */
async function assertMatchedGoodsAreKept(db: PrismaTx, ctx: RequestContext, billId: string): Promise<void> {
    const [row] = await db.$queryRawUnsafe<{ matchId: string | null }[]>('SELECT erp_bill_match_outdated($1, $2) AS "matchId"', ctx.tenantId, billId);
    if (row?.matchId) {
        throw new ConflictError('Goods this bill was matched to are no longer on the order. Match the bill again before it is posted.', {
            reason: 'ERP_BILL_MATCH_OUTDATED', matchId: row.matchId,
        });
    }
}

export async function postErpSupplierBill(ctx: RequestContext, billId: string, input: ErpBillPostingInput) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpSupplierBill', billId);
    if (!isErpRecordId(billId)) throw notFound('Supplier bill not found.');
    const payable = cleanCode('payableAccount', input.payableAccount);
    const vat = input.vatAccount ? cleanCode('vatAccount', input.vatAccount) : null;
    const vatRecoverable = input.vatRecoverable ?? true;
    if (typeof vatRecoverable !== 'boolean') {
        throw badRequest('Whether the tax is recovered is true or false.', { reason: 'ERP_FIELD_INVALID', field: 'vatRecoverable' });
    }
    const rate = cleanRate(input.rate);

    const bill = await runInTenantContext(ctx, async (db) => {
        const b = await db.erpSupplierBill.findFirst({
            where: { id: billId, tenantId: ctx.tenantId },
            select: {
                id: true, bookId: true, supplierId: true, status: true, billNumber: true, documentDay: true, currency: true,
                netMinor: true, vatMinor: true, grossMinor: true, eurRate: true, expenseAccountCode: true, journalId: true, version: true,
            },
        });
        if (!b) throw notFound('Supplier bill not found.');
        const wanted: Array<{ field: string; code: string; role: ControlRole }> = [{ field: 'payableAccount', code: payable, role: 'PAYABLE' }];
        if (vat) wanted.push({ field: 'vatAccount', code: vat, role: 'VAT' });
        await assertAccountRoles(db, ctx, b.bookId, wanted);
        return b;
    });
    if (bill.status !== 'APPROVED' || !bill.billNumber || !bill.documentDay || !bill.currency || !bill.expenseAccountCode
        || bill.netMinor === null || bill.vatMinor === null || bill.grossMinor === null) {
        throw new ConflictError('Only an approved bill is posted.', { reason: 'ERP_BILL_STATE' });
    }
    if (!bill.journalId && bill.version !== input.expectedVersion) {
        throw erpStaleVersion('supplier bill', await getErpSupplierBill(ctx, billId));
    }
    const planned = billPostingPlan(
        { documentDay: dateAsDay(bill.documentDay), billNumber: bill.billNumber, supplierId: bill.supplierId, currency: bill.currency, netMinor: bill.netMinor, vatMinor: bill.vatMinor, grossMinor: bill.grossMinor },
        { expense: bill.expenseAccountCode, payable, vat },
        vatRecoverable,
        // A foreign bill posts at the rate its tax is reported at, unless the accountant names another.
        rate ?? (bill.eurRate ? euroPerUnit(bill.eurRate) : undefined),
    );
    if ('refused' in planned) planRefused(planned.refused);

    const stillApproved = async (db: PrismaTx) => {
        const now = await db.erpSupplierBill.findFirst({ where: { id: bill.id, tenantId: ctx.tenantId }, select: { status: true } });
        if (now?.status !== 'APPROVED') throw new ConflictError('Only an approved bill is posted.', { reason: 'ERP_BILL_STATE' });
        await assertNoMatchHolds(db, ctx, bill.id);
        await assertMatchedGoodsAreKept(db, ctx, bill.id);
        await assertBillNeedsNoMatch(db, ctx, bill);
    };
    const effects = await postPlan(
        ctx, bill.bookId,
        { system: ERP_BILLS_SOURCE_SYSTEM, documentType: 'SUPPLIER_BILL', sourceId: bill.id, documentDate: dateAsDay(bill.documentDay), memo: `Supplier bill ${bill.billNumber}` },
        [planned.plan], stillApproved,
    );
    const billing = effects[0];

    const stamped = await runInTenantContext(ctx, async (db) => {
        await lockErpBook(db, bill.bookId);
        const now = await db.erpSupplierBill.findFirst({ where: { id: bill.id, tenantId: ctx.tenantId }, select: { journalId: true, version: true } });
        if (!now) throw notFound('Supplier bill not found.');
        if (now.journalId) return false;
        const moved = await db.erpSupplierBill.updateMany({
            where: { id: bill.id, tenantId: ctx.tenantId, status: 'APPROVED', journalId: null, version: now.version },
            data: { journalId: billing.journalId, version: now.version + 1 },
        });
        if (moved.count !== 1) throw erpStaleVersion('supplier bill', { id: bill.id });
        await logEvent(db, ctx, {
            action: 'ERP_SUPPLIER_BILL_POSTED', entityType: 'ErpSupplierBill', entityId: bill.id,
            detailsJson: audit('erp_supplier_bill_posted', {
                bookId: bill.bookId, journalId: billing.journalId, number: billing.number, status: billing.status, vatRecoverable,
            }),
        });
        return true;
    });
    return { bill: await getErpSupplierBill(ctx, billId), journals: effects, replayed: !stamped };
}
