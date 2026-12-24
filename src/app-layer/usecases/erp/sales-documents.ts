/**
 * ERP sales issuance (Inflect Business P16.1): invoices, advance invoices,
 * debit and credit notes, and voids.
 *
 * An invoice issues ONE routed source revision whose issuer is ERP (P14.3):
 * a native order or manual entry (a direct ERP draft), or a CRM invoice
 * request accepted by value through `crm-invoice-request/1`, CRM's versioned
 * handoff of an approved invoice intent. ERP reads no CRM table: the request's
 * lines must hash to what the binding received, and its buyer must be the ERP
 * customer an EFFECTIVE mapping names for the CRM account.
 *
 * What a document says is frozen when it is written (trigger): the tax point,
 * the buyer as the customer record read then, the lines and totals, the
 * settlement channel and its fiscal treatment. Invoices and notes share one
 * gapless sequence per book, given under the book's lock; a number stays
 * with its document, voided or not. A retry of an issuance, under the same
 * command id or, for an invoice, from another session naming the same source
 * revision with the same content, answers with the document already written:
 * one number, never two.
 *
 * A sale ERP cannot complete is HELD, never numbered: an unclassified
 * settlement, a settlement needing a fiscal receipt (ERP issues none and is
 * not listed sales software), an unnamed outlet, or a buyer outside Bulgaria.
 * Held is final for that source revision; a corrected sale is a new revision.
 *
 * A note relates to an issued invoice of the same book and buyer; a credit
 * note never credits more, per VAT rate, than the invoice and its debit notes
 * less earlier credit notes. A document is voided, keeping its number, only
 * while it is not posted, has no notes and its period is open; otherwise it is
 * corrected by a note. Nothing here sends, posts or contacts a provider.
 *
 * @module usecases/erp/sales-documents
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate, isCalendarDay, periodOfDay } from '@/lib/erp/books';
import { REHEARSAL_NUMBER_PREFIX } from '@/lib/erp/cutover/areas';
import { ERP_FISCAL_RECEIPT_CHANNELS_ACTIVE, ERP_ISSUANCE_ACTIVE } from '@/lib/erp/issuance-brake';
import { priceSale, sourceContentHash, type SaleLine } from '@/lib/erp/routing';
import {
    creditNoteExceeds,
    ERP_NOTE_REASONS,
    ERP_PAYMENT_CHANNELS,
    ERP_VOID_CODES,
    fiscalTreatmentOf,
    formatDocumentNumber,
    addDays,
    issueDayAllowed,
    nextDocumentNumber,
    renderedSha256,
    renderSalesDocument,
    saleHoldFor,
    salesContentHash,
    type ErpPaymentChannelCode,
    type ErpSalesKind,
    type FrozenBuyer,
    type FrozenSeller,
    type SalesContent,
} from '@/lib/erp/sales';
import { readPolicyInForceInTx } from './books';
import { assertNoLostEffectInTx } from './cutover/lost-effects';
import { cleanLines } from './routing';
import { reportedInFrozenPackageInTx } from './tax-support';
import {
    assertErp,
    assertErpCommandId,
    assertErpPerson,
    erpFingerprint,
    erpPageSize,
    erpStaleVersion,
    isErpRecordId,
} from './policy';
import { assertErpEffectsOpenInTx, isErpRehearsalInTx } from './cutover/authority';

/** The series a book's invoices and notes are numbered in. */
export const ERP_SALES_SERIES_KIND = 'INVOICE';
/** The source system a sales document's journals are posted under (P16.3). */
export const ERP_SALES_SOURCE_SYSTEM = 'ERP_SALES';
const OUTLET_REF = /^[A-Za-z0-9._:/-]{1,60}$/;

const documentSelect = {
    id: true, bookId: true, kind: true, status: true, advance: true, routedSourceId: true, relatesToDocumentId: true,
    noteReason: true, seriesPrefix: true, number: true, documentNumber: true, taxPointDay: true, issueDay: true, dueDay: true,
    currency: true, customerId: true, sellerJson: true, buyerJson: true, linesJson: true, netMinor: true, vatMinor: true, grossMinor: true,
    vatRegistered: true, paymentChannel: true, fiscalTreatment: true, outletRef: true, holdCode: true, contentHash: true,
    artifactRevision: true, artifactSha256: true, commandId: true, commandHash: true, voidCode: true, voidedByUserId: true, voidedAt: true,
    journalId: true, createdByUserId: true, issuedAt: true, version: true, createdAt: true,
} satisfies Prisma.ErpSalesDocumentSelect;

export type ErpSalesDocumentRow = Prisma.ErpSalesDocumentGetPayload<{ select: typeof documentSelect }>;

export function salesDocumentView(d: ErpSalesDocumentRow) {
    const { commandHash: _hash, ...rest } = d;
    return {
        ...rest,
        taxPointDay: dateAsDay(d.taxPointDay),
        issueDay: dateAsDay(d.issueDay),
        dueDay: d.dueDay ? dateAsDay(d.dueDay) : null,
        lines: d.linesJson as unknown as SaleLine[],
        buyer: d.buyerJson as unknown as FrozenBuyer,
        seller: d.sellerJson as unknown as FrozenSeller,
    };
}
export type ErpSalesDocumentView = ReturnType<typeof salesDocumentView>;

function audit(event: string, details: Record<string, unknown>): Record<string, unknown> {
    return { category: 'custom', event, ...details };
}

async function lockBook(db: PrismaTx, bookId: string): Promise<void> {
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-book:${bookId}`);
}

function issuancePaused(): never {
    throw new ConflictError('Issuance is paused while documents are recovered. Issued documents stay readable.', { reason: 'ERP_ISSUANCE_PAUSED' });
}

function cleanChannel(value: unknown): ErpPaymentChannelCode {
    if (!(ERP_PAYMENT_CHANNELS as readonly unknown[]).includes(value)) {
        throw badRequest('A payment channel is one of the listed settlement mechanisms.', { reason: 'ERP_FIELD_INVALID', field: 'paymentChannel' });
    }
    return value as ErpPaymentChannelCode;
}

function cleanDueDay(issueDay: string, value: unknown): string {
    if (typeof value !== 'string' || !isCalendarDay(value) || value < issueDay || value > addDays(issueDay, 365)) {
        throw badRequest('The due day is YYYY-MM-DD, on or after the issue day and within 365 days.', { reason: 'ERP_FIELD_INVALID', field: 'dueDay' });
    }
    return value;
}

function cleanOutlet(value: unknown): string | null {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string' || !OUTLET_REF.test(value)) {
        throw badRequest('An outlet reference is 1 to 60 letters, digits or ._:/-.', { reason: 'ERP_FIELD_INVALID', field: 'outletRef' });
    }
    return value;
}

async function readDocument(db: PrismaTx, ctx: RequestContext, documentId: string) {
    if (!isErpRecordId(documentId)) throw notFound('Sales document not found.');
    const d = await db.erpSalesDocument.findFirst({ where: { id: documentId, tenantId: ctx.tenantId }, select: documentSelect });
    if (!d) throw notFound('Sales document not found.');
    return d;
}

async function readSeller(db: PrismaTx, ctx: RequestContext, bookId: string): Promise<FrozenSeller & { status: string }> {
    const book = await db.erpBook.findFirst({
        where: { id: bookId, tenantId: ctx.tenantId }, select: { entityLabel: true, taxpayerId: true, vatNumber: true, status: true },
    });
    if (!book) throw notFound('Book not found.');
    return book;
}

async function readOpenPeriod(db: PrismaTx, ctx: RequestContext, bookId: string, day: string) {
    const period = await db.erpFiscalPeriod.findFirst({
        where: { tenantId: ctx.tenantId, bookId, periodCode: periodOfDay(day) }, select: { status: true, currency: true },
    });
    if (!period) throw new ConflictError('No period is open for the tax point.', { reason: 'ERP_PERIOD_NOT_OPEN' });
    if (period.status !== 'OPEN') throw new ConflictError('The tax point\'s period is closed.', { reason: 'ERP_PERIOD_CLOSED' });
    return period;
}

/** The buyer as the customer record reads on the tax point. */
async function readBuyer(db: PrismaTx, ctx: RequestContext, customerId: string, day: string): Promise<FrozenBuyer> {
    if (!isErpRecordId(customerId)) throw notFound('Customer not found.');
    const c = await db.erpCustomer.findFirst({
        where: { id: customerId, tenantId: ctx.tenantId },
        select: { customerNumber: true, legalName: true, partyKind: true, countryCode: true, status: true },
    });
    if (!c) throw notFound('Customer not found.');
    if (c.status !== 'ACTIVE') throw new ConflictError('This customer is not active.', { reason: 'ERP_CUSTOMER_INACTIVE' });
    const at = dayAsDate(day);
    const regs = await db.erpTaxRegistration.findMany({
        where: { tenantId: ctx.tenantId, customerId, validFrom: { lte: at }, OR: [{ validTo: null }, { validTo: { gte: at } }] },
        select: { registrationKind: true, countryCode: true, registrationNumber: true },
        orderBy: { validFrom: 'desc' },
        take: 10,
    });
    const vat = regs.find((r) => r.registrationKind === 'VAT');
    const company = regs.find((r) => r.registrationKind === 'COMPANY');
    return {
        customerNumber: c.customerNumber, legalName: c.legalName, partyKind: c.partyKind, countryCode: c.countryCode,
        vatNumber: vat ? `${vat.countryCode}${vat.registrationNumber}` : null, companyNumber: company?.registrationNumber ?? null,
    };
}

/** The series in force and whether the book charges VAT, on a day. */
async function readNumbering(db: PrismaTx, ctx: RequestContext, bookId: string, day: string) {
    const policy = await readPolicyInForceInTx(db, ctx.tenantId, bookId, day);
    if (!policy) throw new ConflictError('No accounting policy is in force on the tax point.', { reason: 'ERP_POLICY_MISSING' });
    const series = policy.documentSeries.find((s) => s.documentKind === ERP_SALES_SERIES_KIND);
    if (!series) throw new ConflictError('The policy in force names no invoice series.', { reason: 'ERP_SERIES_MISSING' });
    return { series, vatRegistered: policy.vatStatus === 'REGISTERED' };
}

/**
 * The next number of the book, under the book's lock. A rehearsal numbers with
 * its own prefix, so none of its numbers can pass for a real one; the series'
 * next number may be the live company's and too long to follow that prefix, and
 * then the rehearsal counts from one.
 */
async function giveNumber(db: PrismaTx, ctx: RequestContext, bookId: string, series: { prefix: string; nextNumber: number }, rehearsal: boolean) {
    const last = await db.erpSalesDocument.findFirst({
        where: { tenantId: ctx.tenantId, bookId, number: { not: null } }, orderBy: { number: 'desc' }, select: { number: true },
    });
    const floor = await db.erpNumberFloor.findFirst({ where: { tenantId: ctx.tenantId, bookId }, orderBy: { floorNumber: 'desc' }, select: { floorNumber: true } });
    const prefix = rehearsal ? REHEARSAL_NUMBER_PREFIX : series.prefix;
    const seriesNext = rehearsal && !formatDocumentNumber(prefix, series.nextNumber) ? 1 : series.nextNumber;
    const number = nextDocumentNumber(last?.number ?? null, seriesNext, floor?.floorNumber);
    const documentNumber = formatDocumentNumber(prefix, number);
    if (!documentNumber) throw new ConflictError('The series has no ten-digit number left.', { reason: 'ERP_SERIES_EXHAUSTED' });
    return { prefix, number, documentNumber };
}

function assertVatFits(lines: readonly SaleLine[], vatRegistered: boolean): void {
    if (!vatRegistered && lines.some((l) => l.vatRateBp > 0)) {
        throw badRequest('A book not registered for VAT charges none.', { reason: 'ERP_SALES_VAT_NOT_REGISTERED', field: 'lines' });
    }
}

function assertTotals(lines: readonly SaleLine[]) {
    const priced = priceSale(lines);
    if (priced.netMinor < 0 || priced.vatMinor < 0 || priced.grossMinor < 1 || priced.grossMinor > 2_000_000_000) {
        throw badRequest('A document totals more than zero and at most 20,000,000.00.', { reason: 'ERP_FIELD_INVALID', field: 'lines' });
    }
    return priced;
}

interface WriteInput {
    bookId: string;
    kind: ErpSalesKind;
    advance: boolean;
    routedSourceId: string | null;
    relatesTo: { id: string; documentNumber: string } | null;
    noteReason: string | null;
    taxPointDay: string;
    issueDay: string;
    dueDay: string | null;
    currency: string;
    customerId: string;
    buyer: FrozenBuyer;
    seller: FrozenSeller;
    lines: SaleLine[];
    vatRegistered: boolean;
    channel: ErpPaymentChannelCode;
    outletRef: string | null;
    commandId: string;
    commandHash: string;
    series: { prefix: string; nextNumber: number };
    rehearsal: boolean;
    /** A document lost in a restore is written again as it was: its own number, and its id when it is known. */
    again?: { id?: string; number: number; lostEffectId: string };
}

/** The number a lost document had, in the series in force. */
function numberAgain(prefix: string, number: number) {
    const documentNumber = formatDocumentNumber(prefix, number);
    if (!documentNumber) throw new ConflictError('The series has no ten-digit number left.', { reason: 'ERP_SERIES_EXHAUSTED' });
    return { prefix, number, documentNumber };
}

/** What a document says: hashed, rendered and frozen. */
function contentOf(w: Omit<WriteInput, 'commandId' | 'commandHash' | 'series' | 'rehearsal' | 'again'>, documentNumber: string | null): SalesContent {
    return {
        kind: w.kind, advance: w.advance, documentNumber, relatesToNumber: w.relatesTo?.documentNumber ?? null,
        noteReason: w.noteReason, taxPointDay: w.taxPointDay, issueDay: w.issueDay, dueDay: w.dueDay, currency: w.currency, seller: {
            entityLabel: w.seller.entityLabel, taxpayerId: w.seller.taxpayerId, vatNumber: w.seller.vatNumber,
        },
        buyer: w.buyer, lines: w.lines, vatRegistered: w.vatRegistered, paymentChannel: w.channel,
    };
}

/** Write a document held or numbered, with its content hash and rendering. */
async function writeDocument(db: PrismaTx, ctx: RequestContext, w: WriteInput): Promise<ErpSalesDocumentRow> {
    const priced = assertTotals(w.lines);
    const hold = saleHoldFor({
        channel: w.channel, kind: w.kind, outletRef: w.outletRef, buyerCountry: w.buyer.countryCode,
        receiptChannelsActive: ERP_FISCAL_RECEIPT_CHANNELS_ACTIVE,
    });
    const numbered = hold ? null : w.again ? numberAgain(w.series.prefix, w.again.number) : await giveNumber(db, ctx, w.bookId, w.series, w.rehearsal);
    const content = contentOf(w, numbered?.documentNumber ?? null);
    const row = await db.erpSalesDocument.create({
        data: {
            ...(w.again?.id ? { id: w.again.id } : {}), tenantId: ctx.tenantId, bookId: w.bookId, kind: w.kind, status: hold ? 'HELD' : 'ISSUED', advance: w.advance,
            routedSourceId: w.routedSourceId, relatesToDocumentId: w.relatesTo?.id ?? null, noteReason: w.noteReason,
            seriesPrefix: numbered?.prefix ?? null, number: numbered?.number ?? null, documentNumber: numbered?.documentNumber ?? null,
            taxPointDay: dayAsDate(w.taxPointDay), issueDay: dayAsDate(w.issueDay), dueDay: w.dueDay ? dayAsDate(w.dueDay) : null, currency: w.currency, customerId: w.customerId,
            sellerJson: content.seller as unknown as Prisma.InputJsonValue, buyerJson: w.buyer as unknown as Prisma.InputJsonValue, linesJson: w.lines as unknown as Prisma.InputJsonValue,
            netMinor: priced.netMinor, vatMinor: priced.vatMinor, grossMinor: priced.grossMinor, vatRegistered: w.vatRegistered,
            paymentChannel: w.channel, fiscalTreatment: fiscalTreatmentOf(w.channel, w.kind), outletRef: w.outletRef, holdCode: hold,
            contentHash: salesContentHash(content), artifactSha256: numbered ? renderedSha256(renderSalesDocument(content, w.rehearsal)) : null,
            commandId: w.commandId, commandHash: w.commandHash, createdByUserId: ctx.userId as string, issuedAt: hold ? null : new Date(),
        },
        select: documentSelect,
    });
    await logEvent(db, ctx, {
        action: hold ? 'ERP_SALES_DOCUMENT_HELD' : 'ERP_SALES_DOCUMENT_ISSUED', entityType: 'ErpSalesDocument', entityId: row.id,
        detailsJson: audit(hold ? 'erp_sales_document_held' : 'erp_sales_document_issued', {
            bookId: w.bookId, kind: w.kind, advance: w.advance, documentNumber: row.documentNumber, currency: w.currency,
            grossMinor: row.grossMinor, paymentChannel: w.channel, fiscalTreatment: row.fiscalTreatment, ...(hold ? { holdCode: hold } : {}),
            ...(w.again ? { lostEffectId: w.again.lostEffectId } : {}),
        }),
    });
    return row;
}

/** A command id already used: the same request replays, another is refused. */
async function byCommand(db: PrismaTx, ctx: RequestContext, commandId: string, commandHash: string) {
    const prior = await db.erpSalesDocument.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: documentSelect });
    if (!prior) return null;
    if (prior.commandHash !== commandHash) {
        throw new ConflictError('This command id was used for another document.', { reason: 'ERP_SALES_COMMAND_REUSED' });
    }
    return prior;
}

// ─── Invoices ─────────────────────────────────────────────────────────────

export interface ErpSalesInvoiceInput {
    commandId: string;
    routedSourceId: string;
    /** The source revision's lines, as routed: they must hash to the binding. */
    lines: SaleLine[];
    customerId: string;
    /** The CRM account a CRM invoice request is for; only then. */
    crmAccountId?: string | null;
    issueDay: string;
    /** When payment is due: on or after the issue day, within 365 days. */
    dueDay: string;
    paymentChannel: ErpPaymentChannelCode;
    outletRef?: string | null;
    advance?: boolean;
}

/**
 * Issue the invoice of a routed source revision. The same command, or the
 * same source revision with the same content under another command, answers
 * with the document already written.
 */
export async function issueErpSalesInvoice(ctx: RequestContext, input: ErpSalesInvoiceInput) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpSalesDocument', input.routedSourceId ?? '-');
    const commandId = assertErpCommandId(input.commandId);
    if (!isErpRecordId(input.routedSourceId)) throw notFound('Routed source not found.');
    const lines = cleanLines(input.lines);
    const channel = cleanChannel(input.paymentChannel);
    const outletRef = cleanOutlet(input.outletRef);
    if (!isCalendarDay(input.issueDay)) throw badRequest('The issue day is YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field: 'issueDay' });
    const dueDay = cleanDueDay(input.issueDay, input.dueDay);
    const crmAccountId = input.crmAccountId ?? null;
    const advance = input.advance === true;
    const request = {
        kind: 'INVOICE', routedSourceId: input.routedSourceId, lines, customerId: input.customerId, crmAccountId,
        issueDay: input.issueDay, dueDay, paymentChannel: channel, outletRef, advance,
    };
    const commandHash = erpFingerprint(request);

    const outcome = await runInTenantContext(ctx, async (db) => {
        const binding = await db.erpRoutedSource.findFirst({
            where: { id: input.routedSourceId, tenantId: ctx.tenantId },
            select: {
                id: true, bookId: true, issuer: true, status: true, reviewCode: true, sourceKind: true, sourceRef: true,
                sourceRevision: true, contractVersion: true, documentDay: true, currency: true, sourceHash: true,
            },
        });
        if (!binding) throw notFound('Routed source not found.');
        await lockBook(db, binding.bookId);
        const replay = await byCommand(db, ctx, commandId, commandHash);
        if (replay) return { row: replay, replayed: true };
        const issued = await db.erpSalesDocument.findFirst({
            where: { tenantId: ctx.tenantId, routedSourceId: binding.id, kind: 'INVOICE' }, select: documentSelect,
        });
        if (issued) {
            // The same source revision asked again with the same content (a
            // lost response, another session): the document already written.
            if (issued.commandHash === commandHash) return { row: issued, replayed: true };
            throw new ConflictError('This source revision already has its document.', {
                reason: 'ERP_SALES_SOURCE_ISSUED', documentId: issued.id, status: issued.status,
            });
        }
        if (!ERP_ISSUANCE_ACTIVE) issuancePaused();
        if (binding.issuer !== 'NATIVE_ERP') {
            throw new ConflictError('This source is issued by the external handoff, not by ERP.', { reason: 'ERP_SOURCE_NOT_NATIVE' });
        }
        if (!(binding.status === 'ROUTED' || (binding.status === 'REVIEWED' && binding.reviewCode === 'CONFIRMED'))) {
            throw new ConflictError('This source is waiting for review or was voided.', { reason: 'ERP_SOURCE_NOT_ISSUABLE' });
        }
        const documentDay = dateAsDay(binding.documentDay);
        const hash = sourceContentHash({
            sourceKind: binding.sourceKind, sourceRef: binding.sourceRef, sourceRevision: binding.sourceRevision,
            contractVersion: binding.contractVersion, documentDay, currency: binding.currency, lines,
        });
        if (hash !== binding.sourceHash) {
            throw new ConflictError('These lines are not the routed revision\'s.', { reason: 'ERP_SALES_LINES_DIFFER' });
        }
        if (binding.sourceKind === 'CRM_INVOICE_REQUEST') {
            if (typeof crmAccountId !== 'string' || crmAccountId.length < 1 || crmAccountId.length > 64) {
                throw badRequest('A CRM invoice request names its CRM account.', { reason: 'ERP_FIELD_INVALID', field: 'crmAccountId' });
            }
            const mapping = await db.erpCrmMapping.findFirst({
                where: { tenantId: ctx.tenantId, crmEntity: 'CRM_ACCOUNT', crmRecordId: crmAccountId, state: 'EFFECTIVE' },
                select: { customerId: true },
            });
            if (!mapping || mapping.customerId !== input.customerId) {
                throw new ConflictError('The CRM account is not mapped to this customer.', { reason: 'ERP_SALES_BUYER_UNMAPPED' });
            }
        } else if (crmAccountId !== null) {
            throw badRequest('Only a CRM invoice request names a CRM account.', { reason: 'ERP_FIELD_INVALID', field: 'crmAccountId' });
        }
        if (!issueDayAllowed(documentDay, input.issueDay)) {
            throw badRequest('An invoice is issued on its tax point or within five days after it.', { reason: 'ERP_SALES_ISSUE_DAY', field: 'issueDay' });
        }
        const seller = await readSeller(db, ctx, binding.bookId);
        if (seller.status !== 'OPEN') throw new ConflictError('This book is archived.', { reason: 'ERP_BOOK_ARCHIVED' });
        const period = await readOpenPeriod(db, ctx, binding.bookId, documentDay);
        if (period.currency !== binding.currency) throw new ConflictError('The source currency is not the period\'s.', { reason: 'ERP_SOURCE_CURRENCY' });
        const { series, vatRegistered } = await readNumbering(db, ctx, binding.bookId, documentDay);
        assertVatFits(lines, vatRegistered);
        await assertNoLostEffectInTx(db, ctx.tenantId, { bookId: binding.bookId, sourceReference: binding.sourceRef, kind: 'SALES_DOCUMENT' });
        const buyer = await readBuyer(db, ctx, input.customerId, documentDay);
        const { rehearsal } = await assertErpEffectsOpenInTx(db, ctx, { bookId: binding.bookId, domain: 'SALES', act: 'ISSUE' });
        const row = await writeDocument(db, ctx, {
            bookId: binding.bookId, kind: 'INVOICE', advance, routedSourceId: binding.id, relatesTo: null, noteReason: null,
            taxPointDay: documentDay, issueDay: input.issueDay, dueDay, currency: binding.currency, customerId: input.customerId, buyer, seller,
            lines, vatRegistered, channel, outletRef, commandId, commandHash, series, rehearsal,
        });
        return { row, replayed: false };
    });
    return { ...salesDocumentView(outcome.row), replayed: outcome.replayed };
}

// ─── Notes ────────────────────────────────────────────────────────────────

export interface ErpSalesNoteInput {
    commandId: string;
    kind: 'DEBIT_NOTE' | 'CREDIT_NOTE';
    /** What the note changes, per line, as positive net amounts. */
    lines: SaleLine[];
    noteReason: (typeof ERP_NOTE_REASONS)[number];
    taxPointDay: string;
    issueDay: string;
    /** A debit note's due day; a credit note has none. */
    dueDay?: string | null;
    paymentChannel: ErpPaymentChannelCode;
    outletRef?: string | null;
}

/** Issue a debit or credit note relating to an issued invoice. */
export async function issueErpSalesNote(ctx: RequestContext, invoiceId: string, input: ErpSalesNoteInput) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpSalesDocument', invoiceId);
    const commandId = assertErpCommandId(input.commandId);
    if (input.kind !== 'DEBIT_NOTE' && input.kind !== 'CREDIT_NOTE') throw badRequest('A note is a debit or a credit note.', { reason: 'ERP_FIELD_INVALID', field: 'kind' });
    if (!(ERP_NOTE_REASONS as readonly string[]).includes(input.noteReason)) throw badRequest('A note gives one of the listed reasons.', { reason: 'ERP_FIELD_INVALID', field: 'noteReason' });
    const lines = cleanLines(input.lines);
    if (lines.some((l) => l.netMinor < 1)) throw badRequest('A note line is a positive net amount.', { reason: 'ERP_FIELD_INVALID', field: 'lines' });
    const channel = cleanChannel(input.paymentChannel);
    const outletRef = cleanOutlet(input.outletRef);
    if (!isCalendarDay(input.taxPointDay)) throw badRequest('The tax point is YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field: 'taxPointDay' });
    if (!isCalendarDay(input.issueDay)) throw badRequest('The issue day is YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field: 'issueDay' });
    if (!issueDayAllowed(input.taxPointDay, input.issueDay)) {
        throw badRequest('A note is issued on its tax point or within five days after it.', { reason: 'ERP_SALES_ISSUE_DAY', field: 'issueDay' });
    }
    let dueDay: string | null = null;
    if (input.kind === 'DEBIT_NOTE') dueDay = cleanDueDay(input.issueDay, input.dueDay);
    else if (input.dueDay !== undefined && input.dueDay !== null) {
        throw badRequest('A credit note has no due day.', { reason: 'ERP_FIELD_INVALID', field: 'dueDay' });
    }
    const commandHash = erpFingerprint({
        kind: input.kind, invoiceId, lines, noteReason: input.noteReason, taxPointDay: input.taxPointDay, issueDay: input.issueDay, dueDay,
        paymentChannel: channel, outletRef,
    });

    const outcome = await runInTenantContext(ctx, async (db) => {
        const invoice = await readDocument(db, ctx, invoiceId);
        await lockBook(db, invoice.bookId);
        const replay = await byCommand(db, ctx, commandId, commandHash);
        if (replay) return { row: replay, replayed: true };
        if (!ERP_ISSUANCE_ACTIVE) issuancePaused();
        const fresh = await readDocument(db, ctx, invoiceId);
        if (fresh.kind !== 'INVOICE' || fresh.status !== 'ISSUED' || !fresh.documentNumber) {
            throw new ConflictError('A note relates to an issued invoice.', { reason: 'ERP_SALES_NOTE_TARGET' });
        }
        if (input.taxPointDay < dateAsDay(fresh.taxPointDay)) {
            throw badRequest('A note\'s tax point is on or after its invoice\'s.', { reason: 'ERP_FIELD_INVALID', field: 'taxPointDay' });
        }
        const seller = await readSeller(db, ctx, fresh.bookId);
        if (seller.status !== 'OPEN') throw new ConflictError('This book is archived.', { reason: 'ERP_BOOK_ARCHIVED' });
        const period = await readOpenPeriod(db, ctx, fresh.bookId, input.taxPointDay);
        if (period.currency !== fresh.currency) {
            throw new ConflictError('A note is in its invoice\'s currency, which is not the period\'s.', { reason: 'ERP_SALES_NOTE_CURRENCY' });
        }
        const { series, vatRegistered } = await readNumbering(db, ctx, fresh.bookId, input.taxPointDay);
        assertVatFits(lines, vatRegistered);
        if (input.kind === 'CREDIT_NOTE') {
            const history = await db.erpSalesDocument.findMany({
                where: { tenantId: ctx.tenantId, relatesToDocumentId: fresh.id, status: 'ISSUED' },
                select: { kind: true, linesJson: true },
                take: 500,
            });
            const over = creditNoteExceeds(
                fresh.linesJson as unknown as SaleLine[],
                history.map((h) => ({ kind: h.kind as 'DEBIT_NOTE' | 'CREDIT_NOTE', lines: h.linesJson as unknown as SaleLine[] })),
                lines,
            );
            if (over.length > 0) {
                throw new ConflictError('A credit note credits more than is left on the invoice.', { reason: 'ERP_SALES_CREDIT_EXCEEDS', vatRatesBp: over });
            }
        }
        const { rehearsal } = await assertErpEffectsOpenInTx(db, ctx, { bookId: fresh.bookId, domain: 'SALES', act: 'ISSUE' });
        const row = await writeDocument(db, ctx, {
            bookId: fresh.bookId, kind: input.kind, advance: false, routedSourceId: null,
            relatesTo: { id: fresh.id, documentNumber: fresh.documentNumber }, noteReason: input.noteReason,
            taxPointDay: input.taxPointDay, issueDay: input.issueDay, dueDay, currency: fresh.currency, customerId: fresh.customerId,
            buyer: fresh.buyerJson as unknown as FrozenBuyer, seller, lines, vatRegistered, channel, outletRef, commandId, commandHash, series, rehearsal,
        });
        return { row, replayed: false };
    });
    return { ...salesDocumentView(outcome.row), replayed: outcome.replayed };
}

// ─── Voids ────────────────────────────────────────────────────────────────

/**
 * Void an issued document that is not posted, has no notes and whose
 * period is open. It keeps its number; nothing else may take it.
 */
export async function voidErpSalesDocument(
    ctx: RequestContext,
    documentId: string,
    input: { expectedVersion: number; voidCode: (typeof ERP_VOID_CODES)[number] },
) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpSalesDocument', documentId);
    if (!(ERP_VOID_CODES as readonly string[]).includes(input.voidCode)) throw badRequest('A void gives one of the listed reasons.', { reason: 'ERP_FIELD_INVALID', field: 'voidCode' });
    const outcome = await runInTenantContext(ctx, async (db) => {
        const d = await readDocument(db, ctx, documentId);
        await lockBook(db, d.bookId);
        const fresh = await readDocument(db, ctx, documentId);
        if (fresh.status === 'VOIDED' && fresh.voidCode === input.voidCode && fresh.version === input.expectedVersion + 1) {
            return { row: fresh, replayed: true };
        }
        if (!ERP_ISSUANCE_ACTIVE) issuancePaused();
        if (fresh.version !== input.expectedVersion) throw erpStaleVersion('sales document', salesDocumentView(fresh));
        if (fresh.status !== 'ISSUED') throw new ConflictError('Only an issued document is voided.', { reason: 'ERP_SALES_DOCUMENT_STATE' });
        if (fresh.journalId) {
            throw new ConflictError('A posted document is corrected by a note, not voided.', { reason: 'ERP_SALES_CORRECT_BY_NOTE' });
        }
        // A posting writes its journals before it stamps the document, each
        // under this lock (P16.3): a journal already written is a posting.
        const posting = await db.erpSourceEvent.findFirst({
            where: { tenantId: ctx.tenantId, bookId: fresh.bookId, sourceSystem: ERP_SALES_SOURCE_SYSTEM, sourceId: fresh.id, journal: { status: { not: 'DISCARDED' } } },
            select: { id: true },
        });
        if (posting) {
            throw new ConflictError('A posted document is corrected by a note, not voided.', { reason: 'ERP_SALES_CORRECT_BY_NOTE' });
        }
        const note = await db.erpSalesDocument.findFirst({
            where: { tenantId: ctx.tenantId, relatesToDocumentId: fresh.id, status: { not: 'HELD' } }, select: { id: true },
        });
        if (note) throw new ConflictError('An invoice with notes is corrected by a note, not voided.', { reason: 'ERP_SALES_CORRECT_BY_NOTE' });
        const period = await db.erpFiscalPeriod.findFirst({
            where: { tenantId: ctx.tenantId, bookId: fresh.bookId, periodCode: periodOfDay(dateAsDay(fresh.taxPointDay)) }, select: { status: true },
        });
        if (period?.status !== 'OPEN') {
            throw new ConflictError('A document of a closed period is corrected by a note, not voided.', { reason: 'ERP_SALES_CORRECT_BY_NOTE' });
        }
        const reported = await reportedInFrozenPackageInTx(db, ctx.tenantId, fresh.bookId, 'SALES_DOCUMENT', fresh.id);
        if (reported) {
            throw new ConflictError('A VAT return reports this document. Correct it by a note.', { reason: 'ERP_SALES_CORRECT_BY_NOTE' });
        }
        await assertErpEffectsOpenInTx(db, ctx, { bookId: fresh.bookId, domain: 'SALES', act: 'ISSUE' });
        const moved = await db.erpSalesDocument.updateMany({
            where: { id: fresh.id, tenantId: ctx.tenantId, status: 'ISSUED', version: fresh.version },
            data: { status: 'VOIDED', voidCode: input.voidCode, voidedByUserId: ctx.userId ?? null, voidedAt: new Date(), version: fresh.version + 1 },
        });
        if (moved.count !== 1) throw erpStaleVersion('sales document', salesDocumentView(fresh));
        const row = await readDocument(db, ctx, documentId);
        await logEvent(db, ctx, {
            action: 'ERP_SALES_DOCUMENT_VOIDED', entityType: 'ErpSalesDocument', entityId: row.id,
            detailsJson: audit('erp_sales_document_voided', { bookId: row.bookId, documentNumber: row.documentNumber, voidCode: input.voidCode }),
        });
        return { row, replayed: false };
    });
    return { ...salesDocumentView(outcome.row), replayed: outcome.replayed };
}

// ─── Reads ────────────────────────────────────────────────────────────────

export async function getErpSalesDocument(ctx: RequestContext, documentId: string) {
    await assertErp(ctx, 'view', 'ErpSalesDocument', documentId);
    return runInTenantContext(ctx, async (db) => salesDocumentView(await readDocument(db, ctx, documentId)));
}

export interface ErpSalesDocumentListQuery {
    bookId?: string;
    status?: 'HELD' | 'ISSUED' | 'VOIDED';
    kind?: ErpSalesKind;
    limit?: number;
    cursor?: string;
}

/** A workspace's sales documents, newest first, a page at a time. */
export async function listErpSalesDocuments(ctx: RequestContext, query: ErpSalesDocumentListQuery = {}) {
    await assertErp(ctx, 'view', 'ErpSalesDocument');
    const take = erpPageSize(query.limit);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.erpSalesDocument.findMany({
            where: {
                tenantId: ctx.tenantId, ...(query.bookId ? { bookId: query.bookId } : {}), ...(query.status ? { status: query.status } : {}),
                ...(query.kind ? { kind: query.kind } : {}),
            },
            select: documentSelect,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: take + 1,
            ...(query.cursor && isErpRecordId(query.cursor) ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const page = rows.slice(0, take).map(salesDocumentView);
        return { items: page, nextCursor: rows.length > take ? page[page.length - 1].id : null };
    });
}

/**
 * The rendered document, from its frozen content. Rendering writes nothing,
 * so an interrupted or repeated rendering can never take a second number;
 * bytes that no longer hash to the stored artifact are refused.
 */
export async function renderErpSalesDocument(ctx: RequestContext, documentId: string) {
    await assertErp(ctx, 'view', 'ErpSalesDocument', documentId);
    return runInTenantContext(ctx, async (db) => {
        const d = await readDocument(db, ctx, documentId);
        if (!d.documentNumber || !d.artifactSha256) throw new ConflictError('A held document has no rendering.', { reason: 'ERP_SALES_DOCUMENT_STATE' });
        const relates = d.relatesToDocumentId
            ? await db.erpSalesDocument.findFirst({ where: { id: d.relatesToDocumentId, tenantId: ctx.tenantId }, select: { documentNumber: true } })
            : null;
        const content: SalesContent = {
            kind: d.kind, advance: d.advance, documentNumber: d.documentNumber, relatesToNumber: relates?.documentNumber ?? null,
            noteReason: d.noteReason, taxPointDay: dateAsDay(d.taxPointDay), issueDay: dateAsDay(d.issueDay),
            dueDay: d.dueDay ? dateAsDay(d.dueDay) : null, currency: d.currency,
            seller: d.sellerJson as unknown as FrozenSeller, buyer: d.buyerJson as unknown as FrozenBuyer, lines: d.linesJson as unknown as SaleLine[], vatRegistered: d.vatRegistered,
            paymentChannel: d.paymentChannel,
        };
        const text = renderSalesDocument(content, await isErpRehearsalInTx(db, ctx.tenantId));
        const sha256 = renderedSha256(text);
        if (sha256 !== d.artifactSha256 || salesContentHash(content) !== d.contentHash) {
            throw new ConflictError('This document no longer renders as it was issued.', { reason: 'ERP_SALES_ARTIFACT_ALTERED' });
        }
        return { documentId: d.id, documentNumber: d.documentNumber, revision: d.artifactRevision, sha256, text, status: d.status };
    });
}

// Shared with the recovery of a document a restore lost (P27), which writes it again as it was.
export {
    assertVatFits, cleanChannel, cleanDueDay, cleanOutlet, contentOf, documentSelect, lockBook, readBuyer, readDocument, readNumbering, readOpenPeriod, readSeller, writeDocument,
    type WriteInput as ErpSalesWriteInput,
};
