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
 * not listed sales software), an unnamed outlet, or a buyer outside Bulgaria
 * that is not a business bought a service from us. Held is final for that
 * source revision; a corrected sale is a new revision.
 *
 * Once its lines state quantities and unit prices, a document is of the full
 * layout: it also takes both addresses, the account the buyer pays into and
 * the ground for charging no VAT (ЗДДС чл. 114 ал. 1), and is refused while
 * one is missing. The API asks every new document for them.
 *
 * From 1 July 2028 every document names an account of the company's, and is
 * refused before it takes a number while none is on file (чл. 114 ал. 1 т. 16).
 *
 * An invoice may be in another currency. It then states how many units one
 * euro was, on a day no later than its tax point, and prints its base and VAT
 * in euro at that rate (чл. 114 ал. 5); its notes keep the currency and rate.
 * Abroad only a service to a business is issued: goods, a private person and a
 * payment by cash or card are each refused by their own code.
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
import { restsOnNumber, viesNumberOfText } from '@/lib/erp/checks/vies-answer';
import { vatStandingInTx } from './vat-checks';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent, type AuditEventDetails } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate, isCalendarDay, periodBounds, periodOfDay } from '@/lib/erp/books';
import { REHEARSAL_NUMBER_PREFIX } from '@/lib/erp/cutover/areas';
import { ERP_FISCAL_RECEIPT_CHANNELS_ACTIVE, ERP_ISSUANCE_ACTIVE } from '@/lib/erp/issuance-brake';
import { ERP_SOURCE_CONTRACT, priceSale, sourceContentHash, type SaleLine } from '@/lib/erp/routing';
import { eurRateMicro, groundBuyerProblem, ibanRequired, isDetailed, needsEurRate, type SaleRate } from '@/lib/erp/pricing';
import { isOtherMemberStateVat, vatPrefixOfCountry } from '@/lib/erp/vat/ruleset';
import { renderSalesPdf } from '@/lib/erp/documents/sales-pdf';
import type { DocumentLocale } from '@/lib/erp/documents/format';
import { saftAddressLine } from '@/lib/erp/saft/profile-rules';
import {
    creditNoteExceeds,
    ERP_NOTE_REASONS,
    ERP_PAYMENT_CHANNELS,
    ERP_VOID_CODES,
    fiscalTreatmentOf,
    formatDocumentNumber,
    addDays,
    issueDayAllowed,
    layoutFor,
    nextDocumentNumber,
    renderedSha256,
    renderSalesDocument,
    saleHoldFor,
    salesContentHash,
    type ErpPaymentChannelCode,
    type ErpSalesKind,
    type FrozenBuyer,
    type FrozenSeller,
    SALES_LAYOUT_FULL,
    type SalesContent,
    type SalesLayout,
} from '@/lib/erp/sales';
import { readPolicyInForceInTx } from './books';
import { appendRequestAnswer } from './request-answers';
import { assertNoLostEffectInTx } from './cutover/lost-effects';
import { bindErpSourceInTx, cleanLines } from './routing';
import { isPublishedRateInTx } from './reference-rates';
import { newestSaftPartiesInTx, newestSaftProfileInTx } from './saft/profile';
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
import { lockErpBook } from './book-lock';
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
    journalId: true, createdByUserId: true, issuedAt: true, version: true, createdAt: true, eurRate: true, eurRateDay: true, eurRateSource: true,
    cancelProtocolDay: true, replacedByDocumentId: true,
} satisfies Prisma.ErpSalesDocumentSelect;

export type ErpSalesDocumentRow = Prisma.ErpSalesDocumentGetPayload<{ select: typeof documentSelect }>;

/** The seller as the document froze them. */
const frozenSeller = (json: Prisma.JsonValue) => json as unknown as FrozenSeller;

export function salesDocumentView(d: ErpSalesDocumentRow) {
    const { commandHash: _hash, ...rest } = d;
    return {
        ...rest,
        taxPointDay: dateAsDay(d.taxPointDay),
        issueDay: dateAsDay(d.issueDay),
        dueDay: d.dueDay ? dateAsDay(d.dueDay) : null,
        eurRateDay: d.eurRateDay ? dateAsDay(d.eurRateDay) : null,
        cancelProtocolDay: d.cancelProtocolDay ? dateAsDay(d.cancelProtocolDay) : null,
        lines: d.linesJson as unknown as SaleLine[],
        buyer: d.buyerJson as unknown as FrozenBuyer,
        seller: frozenSeller(d.sellerJson),
    };
}
export type ErpSalesDocumentView = ReturnType<typeof salesDocumentView>;

function audit(event: string, details: Record<string, unknown>): AuditEventDetails {
    return { category: 'custom', event, ...details };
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

/** How far before its tax point a sale's rate may be from: the month a bill's rate has. */
const RATE_DAYS_BEFORE = 31;

export interface ErpSaleRateInput {
    /** For a currency other than the euro and the lev: how many of its units one euro was. */
    eurRate?: string | null;
    eurRateDay?: string | null;
    eurRateSource?: 'ECB' | 'TYPED' | null;
}

/** The rate as it was asked, for the command's fingerprint: nothing at all when none was. */
export function rateAsked(input: ErpSaleRateInput): { eurRate?: string; eurRateDay?: string; eurRateSource?: 'ECB' | 'TYPED' } {
    if (!input.eurRate && !input.eurRateDay) return {};
    return {
        ...(input.eurRate ? { eurRate: input.eurRate } : {}), ...(input.eurRateDay ? { eurRateDay: input.eurRateDay } : {}),
        eurRateSource: input.eurRateSource === 'ECB' ? 'ECB' : 'TYPED',
    };
}

/**
 * The rate a sale states: none in the period's own currency, and one of
 * another currency for a tax point from 2026 on, since a rate is per euro.
 */
export async function saleRateInTx(db: PrismaTx, sale: { currency: string; periodCurrency: string; taxPointDay: string } & ErpSaleRateInput): Promise<SaleRate | null> {
    const { eurRate, eurRateDay } = sale;
    if (sale.currency === sale.periodCurrency) {
        if (eurRate || eurRateDay) throw badRequest('An invoice in lev or euro has no rate to state.', { reason: 'ERP_FIELD_INVALID', field: 'eurRate' });
        return null;
    }
    if (!needsEurRate(sale.currency) || sale.periodCurrency !== 'EUR') throw new ConflictError('The source currency is not the period\'s.', { reason: 'ERP_SOURCE_CURRENCY' });
    if (!eurRate && !eurRateDay) throw badRequest('Say how many units of the invoice\'s currency one euro was.', { reason: 'ERP_INVOICE_RATE_NEEDED', field: 'eurRate' });
    if (typeof eurRate !== 'string' || eurRateMicro(eurRate) === null) {
        throw badRequest('A euro rate is a positive number with at most six decimals.', { reason: 'ERP_FIELD_INVALID', field: 'eurRate' });
    }
    if (typeof eurRateDay !== 'string' || !isCalendarDay(eurRateDay) || eurRateDay > sale.taxPointDay || eurRateDay < addDays(sale.taxPointDay, -RATE_DAYS_BEFORE)) {
        throw badRequest('The day of the rate is YYYY-MM-DD, on the tax point or within a month before it.', { reason: 'ERP_FIELD_INVALID', field: 'eurRateDay' });
    }
    if (sale.eurRateSource === 'ECB' && !(await isPublishedRateInTx(db, sale.currency, eurRateDay, eurRate))) {
        throw new ConflictError('That is not the rate the European Central Bank published on that day.', { reason: 'ERP_INVOICE_RATE_NOT_PUBLISHED', field: 'eurRate' });
    }
    return { eurRate, eurRateDay, eurRateSource: sale.eurRateSource === 'ECB' ? 'ECB' : 'TYPED' };
}

/** The rate a document was issued at; null on one in lev or euro, and on one written before rates were kept. */
function storedRate(d: Pick<ErpSalesDocumentRow, 'eurRate' | 'eurRateDay' | 'eurRateSource'>): SaleRate | null {
    if (!d.eurRate || !d.eurRateDay || !d.eurRateSource) return null;
    return { eurRate: d.eurRate, eurRateDay: dateAsDay(d.eurRateDay), eurRateSource: d.eurRateSource === 'ECB' ? 'ECB' : 'TYPED' };
}

/** The rate a note takes over from its invoice. */
export function rateOfInvoice(invoice: ErpSalesDocumentRow, periodCurrency: string): SaleRate | null {
    const rate = storedRate(invoice);
    if (invoice.currency !== periodCurrency && !(rate && periodCurrency === 'EUR')) {
        throw new ConflictError('A note is in its invoice\'s currency, which is not the period\'s.', { reason: 'ERP_SALES_NOTE_CURRENCY' });
    }
    return rate;
}

/** The account a note names: its invoice's once the law asks for one, and the company's first before that, as until now. */
export const noteAccount = (invoice: ErpSalesDocumentRow, issueDay: string): string | null =>
    ibanRequired(issueDay) ? frozenSeller(invoice.sellerJson).iban ?? null : null;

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

/** The number as VIES writes it: Greece's prefix is `EL`, not its country code. */
function euVatNumberOf(buyer: FrozenBuyer): string | null {
    return buyer.vatNumber === null ? null : `${vatPrefixOfCountry(buyer.vatNumber.slice(0, 2))}${buyer.vatNumber.slice(2)}`;
}

function abroadFacts(buyer: FrozenBuyer) {
    return { countryCode: buyer.countryCode, isBusiness: buyer.partyKind === 'COMPANY', euVatNumber: isOtherMemberStateVat(euVatNumberOf(buyer)) };
}

type Profile = NonNullable<NonNullable<Awaited<ReturnType<typeof newestSaftProfileInTx>>>['profile']>;

async function profileOf(db: PrismaTx, ctx: RequestContext, bookId: string, issueDay: string): Promise<Profile> {
    const own = (await newestSaftProfileInTx(db, ctx.tenantId, bookId))?.profile;
    if (own && own.ibans.length > 0) return own;
    if (ibanRequired(issueDay)) {
        throw new ConflictError('Add the company\'s address and bank account first: from 1 July 2028 every invoice and note names the account.', { reason: 'ERP_INVOICE_IBAN_MISSING' });
    }
    throw new ConflictError('Add the company\'s address and bank account first: an invoice prints them.', { reason: 'ERP_SALES_SELLER_DETAILS' });
}

/**
 * The account a document names: the one asked for. A note names its invoice's,
 * or the company's first when that one has been closed since.
 */
function accountOf(own: Profile, asked: string | null, isNote: boolean): string {
    const iban = asked ?? own.ibans[0];
    if (own.ibans.includes(iban)) return iban;
    if (isNote) return own.ibans[0];
    throw badRequest('The account to pay into is one of the company\'s own.', { reason: 'ERP_FIELD_INVALID', field: 'payToIban' });
}

/**
 * What a full document says of both sides besides their numbers. The company's
 * address and accounts, and each customer's address, are the ones kept once
 * for every file (`ErpSaftProfile`, `ErpSaftParty`).
 */
async function withAddresses(
    db: PrismaTx, ctx: RequestContext, { bookId, customerId, seller, buyer, payToIban, issueDay, relatesTo }: PartiesInput,
): Promise<{ seller: FrozenSeller; buyer: FrozenBuyer }> {
    const own = await profileOf(db, ctx, bookId, issueDay);
    const iban = accountOf(own, payToIban, relatesTo !== null);
    const party = (await newestSaftPartiesInTx(db, ctx.tenantId, bookId, 'CUSTOMER', [{ id: customerId, countryCode: buyer.countryCode }])).get(customerId)?.details;
    if (!party) throw new ConflictError('Add the customer\'s address first: an invoice prints it.', { reason: 'ERP_SALES_BUYER_ADDRESS' });
    return {
        seller: { entityLabel: seller.entityLabel, taxpayerId: seller.taxpayerId, vatNumber: seller.vatNumber, address: saftAddressLine(own.address), iban },
        buyer: { ...buyer, address: saftAddressLine(party.address) },
    };
}

/** Whether what the lines say about VAT fits the seller and the buyer. */
function assertGroundsFit(lines: readonly SaleLine[], vatRegistered: boolean, buyer: FrozenBuyer): void {
    if (lines.some((l) => (l.ground === 'NOT_REGISTERED') === vatRegistered && l.vatRateBp === 0)) {
        throw badRequest('Only a book not registered for VAT gives that as its ground, and it gives no other.', { reason: 'ERP_SALES_GROUND', field: 'lines', problem: 'REGISTRATION' });
    }
    const problem = groundBuyerProblem(lines, abroadFacts(buyer));
    if (problem === 'BUYER_NOT_A_BUSINESS') {
        throw badRequest('This customer is a private person in another country. The product does not cover such a sale yet: VAT may be due in the customer\'s country.', { reason: 'ERP_SALES_PRIVATE_BUYER_ABROAD', field: 'lines', problem });
    }
    if (problem === 'GOODS_ABROAD') {
        throw badRequest('To a business in another country only a service supplied where it is established can be invoiced here. The product does not cover goods sent abroad yet.', { reason: 'ERP_SALES_GOODS_ABROAD', field: 'lines', problem });
    }
    if (problem) throw badRequest('The ground for charging no VAT does not fit this customer.', { reason: 'ERP_SALES_GROUND', field: 'lines', problem });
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
    /** On a document of another currency than the period's. */
    rate: SaleRate | null;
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
    /** The company's account the buyer pays into; its first one when absent. */
    payToIban: string | null;
    /** Refuse a sale ERP would hold, writing nothing, instead of holding it. */
    refuseHold: boolean;
}

type PartiesInput = Pick<WriteInput, 'bookId' | 'customerId' | 'seller' | 'buyer' | 'payToIban' | 'issueDay' | 'relatesTo'>;

/** The number a lost document had, in the series in force. */
function numberAgain(prefix: string, number: number) {
    const documentNumber = formatDocumentNumber(prefix, number);
    if (!documentNumber) throw new ConflictError('The series has no ten-digit number left.', { reason: 'ERP_SERIES_EXHAUSTED' });
    return { prefix, number, documentNumber };
}

/** What a document says: hashed, rendered and frozen. */
function contentOf(w: Omit<WriteInput, 'commandId' | 'commandHash' | 'series' | 'rehearsal' | 'again' | 'payToIban' | 'refuseHold'> & { layout: SalesLayout }, documentNumber: string | null): SalesContent {
    return {
        kind: w.kind, advance: w.advance, documentNumber, relatesToNumber: w.relatesTo?.documentNumber ?? null,
        noteReason: w.noteReason, taxPointDay: w.taxPointDay, issueDay: w.issueDay, dueDay: w.dueDay, currency: w.currency, seller: {
            entityLabel: w.seller.entityLabel, taxpayerId: w.seller.taxpayerId, vatNumber: w.seller.vatNumber,
            ...(w.layout === SALES_LAYOUT_FULL ? { address: w.seller.address, iban: w.seller.iban } : ibanRequired(w.issueDay) ? { iban: w.seller.iban } : {}),
        },
        buyer: w.buyer, lines: w.lines, vatRegistered: w.vatRegistered, paymentChannel: w.channel, ...(w.rate ?? {}),
    };
}

/** The layout, the parties and the refusals of a full document; a plain one is written as it was given, and names an account once the law asks it. */
async function completed<T extends PartiesInput & Pick<WriteInput, 'lines' | 'vatRegistered'>>(
    db: PrismaTx, ctx: RequestContext, w: T,
): Promise<T & { layout: SalesLayout }> {
    const layout = layoutFor(w.lines);
    if (layout !== SALES_LAYOUT_FULL) {
        if (!ibanRequired(w.issueDay)) return { ...w, layout };
        const iban = accountOf(await profileOf(db, ctx, w.bookId, w.issueDay), w.payToIban, w.relatesTo !== null);
        return { ...w, layout, seller: { ...w.seller, iban } };
    }
    assertGroundsFit(w.lines, w.vatRegistered, w.buyer);
    return { ...w, layout, ...(await withAddresses(db, ctx, w)) };
}

/** Write a document held or numbered, with its content hash and rendering. */
async function writeDocument(db: PrismaTx, ctx: RequestContext, given: WriteInput): Promise<ErpSalesDocumentRow> {
    const priced = assertTotals(given.lines);
    const w = await completed(db, ctx, given);
    const hold = saleHoldFor({
        channel: w.channel, kind: w.kind, outletRef: w.outletRef, buyerCountry: w.buyer.countryCode,
        receiptChannelsActive: ERP_FISCAL_RECEIPT_CHANNELS_ACTIVE,
        ...(w.layout === SALES_LAYOUT_FULL ? { abroad: { lines: w.lines, ...abroadFacts(w.buyer) } } : {}),
    });
    if (hold && w.refuseHold && (w.channel === 'CASH' || w.channel === 'CARD')) {
        throw new ConflictError('A sale paid by cash or card needs a fiscal receipt. ERP prints none, and the product does not cover such a sale yet.', { reason: 'ERP_SALES_CASH_OR_CARD', field: 'paymentChannel', holdCode: hold });
    }
    if (hold && w.refuseHold) {
        throw new ConflictError('ERP cannot issue this sale.', { reason: 'ERP_SALES_WOULD_BE_HELD', holdCode: hold });
    }
    const numbered = hold ? null : w.again ? numberAgain(w.series.prefix, w.again.number) : await giveNumber(db, ctx, w.bookId, w.series, w.rehearsal);
    const content = contentOf(w, numbered?.documentNumber ?? null);
    const row = await db.erpSalesDocument.create({
        data: {
            ...(w.again?.id ? { id: w.again.id } : {}), tenantId: ctx.tenantId, bookId: w.bookId, kind: w.kind, status: hold ? 'HELD' : 'ISSUED', advance: w.advance,
            routedSourceId: w.routedSourceId, relatesToDocumentId: w.relatesTo?.id ?? null, noteReason: w.noteReason,
            seriesPrefix: numbered?.prefix ?? null, number: numbered?.number ?? null, documentNumber: numbered?.documentNumber ?? null,
            taxPointDay: dayAsDate(w.taxPointDay), issueDay: dayAsDate(w.issueDay), dueDay: w.dueDay ? dayAsDate(w.dueDay) : null, currency: w.currency, customerId: w.customerId,
            ...(w.rate ? { eurRate: w.rate.eurRate, eurRateDay: dayAsDate(w.rate.eurRateDay), eurRateSource: w.rate.eurRateSource } : {}),
            sellerJson: content.seller as unknown as Prisma.InputJsonValue, buyerJson: w.buyer as unknown as Prisma.InputJsonValue, linesJson: w.lines as unknown as Prisma.InputJsonValue,
            netMinor: priced.netMinor, vatMinor: priced.vatMinor, grossMinor: priced.grossMinor, vatRegistered: w.vatRegistered,
            paymentChannel: w.channel, fiscalTreatment: fiscalTreatmentOf(w.channel, w.kind), outletRef: w.outletRef, holdCode: hold,
            contentHash: salesContentHash(content), artifactSha256: numbered ? renderedSha256(renderSalesDocument(content, w.layout, w.rehearsal)) : null, artifactRevision: w.layout,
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

export interface ErpSalesInvoiceInput extends ErpSaleRateInput {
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
    payToIban?: string | null;
}

/**
 * Issue the invoice of a routed source revision. The same command, or the
 * same source revision with the same content under another command, answers
 * with the document already written.
 */
export async function issueErpSalesInvoice(ctx: RequestContext, input: ErpSalesInvoiceInput) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpSalesDocument', input.routedSourceId ?? '-');
    return runInTenantContext(ctx, (db) => issueInvoiceInTx(db, ctx, input));
}

async function issueInvoiceInTx(db: PrismaTx, ctx: RequestContext, input: ErpSalesInvoiceInput, refuseHold = false) {
    const commandId = assertErpCommandId(input.commandId);
    if (!isErpRecordId(input.routedSourceId)) throw notFound('Routed source not found.');
    const lines = cleanLines(input.lines);
    const channel = cleanChannel(input.paymentChannel);
    const outletRef = cleanOutlet(input.outletRef);
    if (!isCalendarDay(input.issueDay)) throw badRequest('The issue day is YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field: 'issueDay' });
    const dueDay = cleanDueDay(input.issueDay, input.dueDay);
    const crmAccountId = input.crmAccountId ?? null;
    const advance = input.advance === true;
    const payToIban = input.payToIban ?? null;
    const request = {
        kind: 'INVOICE', routedSourceId: input.routedSourceId, lines, customerId: input.customerId, crmAccountId,
        issueDay: input.issueDay, dueDay, paymentChannel: channel, outletRef, advance, ...(payToIban ? { payToIban } : {}), ...rateAsked(input),
    };
    const commandHash = erpFingerprint(request);

    const answer = (row: ErpSalesDocumentRow, replayed: boolean) => ({ ...salesDocumentView(row), replayed });
    const binding = await db.erpRoutedSource.findFirst({
        where: { id: input.routedSourceId, tenantId: ctx.tenantId },
        select: {
            id: true, bookId: true, issuer: true, status: true, reviewCode: true, sourceKind: true, sourceRef: true,
            sourceRevision: true, contractVersion: true, documentDay: true, currency: true, sourceHash: true,
        },
    });
    if (!binding) throw notFound('Routed source not found.');
    await lockErpBook(db, binding.bookId);
    const replay = await byCommand(db, ctx, commandId, commandHash);
    if (replay) return answer(replay, true);
    const issued = await db.erpSalesDocument.findFirst({
        where: { tenantId: ctx.tenantId, routedSourceId: binding.id, kind: 'INVOICE' }, select: documentSelect,
    });
    if (issued) {
        // The same source revision asked again with the same content (a
        // lost response, another session): the document already written.
        if (issued.commandHash === commandHash) return answer(issued, true);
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
        throw badRequest('An invoice is issued on its tax point or within the days the VAT Act gives after it.', { reason: 'ERP_SALES_ISSUE_DAY', field: 'issueDay' });
    }
    const seller = await readSeller(db, ctx, binding.bookId);
    if (seller.status !== 'OPEN') throw new ConflictError('This book is archived.', { reason: 'ERP_BOOK_ARCHIVED' });
    const period = await readOpenPeriod(db, ctx, binding.bookId, documentDay);
    const rate = await saleRateInTx(db, { ...rateAsked(input), currency: binding.currency, periodCurrency: period.currency, taxPointDay: documentDay });
    const { series, vatRegistered } = await readNumbering(db, ctx, binding.bookId, documentDay);
    assertVatFits(lines, vatRegistered);
    await assertNoLostEffectInTx(db, ctx.tenantId, { bookId: binding.bookId, sourceReference: binding.sourceRef, kind: 'SALES_DOCUMENT' });
    const buyer = await readBuyer(db, ctx, input.customerId, documentDay);
    const { rehearsal } = await assertErpEffectsOpenInTx(db, ctx, { bookId: binding.bookId, domain: 'SALES', act: 'ISSUE' });
    const row = await writeDocument(db, ctx, {
        bookId: binding.bookId, kind: 'INVOICE', advance, routedSourceId: binding.id, relatesTo: null, noteReason: null,
        taxPointDay: documentDay, issueDay: input.issueDay, dueDay, currency: binding.currency, rate, customerId: input.customerId, buyer, seller,
        lines, vatRegistered, channel, outletRef, commandId, commandHash, series, rehearsal, payToIban, refuseHold,
    });
    await appendRequestAnswer(db, ctx, row, binding.sourceKind);
    return answer(row, false);
}

// ─── A written invoice ────────────────────────────────────────────────────

const WRITTEN_REF = 'written-';

/** Whether a sale was written as an invoice here, so its source was routed with the invoice and never apart from it. */
const isWrittenSaleRef = (ref: string | null): boolean => ref !== null && /^written-[0-9a-f]{24}$/.test(ref);

/** Route a written invoice's sale. The same reference and content again answers with the same source. */
function bindWrittenSaleInTx(db: PrismaTx, ctx: RequestContext, sale: { bookId: string; ref: string; taxPointDay: string; currency?: string; lines: SaleLine[] }) {
    return bindErpSourceInTx(db, ctx, {
        bookId: sale.bookId, eventId: `written-invoice:${sale.ref.slice(WRITTEN_REF.length)}`, sourceKind: 'MANUAL_ENTRY', sourceRef: sale.ref, sourceRevision: 1,
        contractVersion: ERP_SOURCE_CONTRACT, documentDay: sale.taxPointDay, currency: sale.currency ?? periodBounds(periodOfDay(sale.taxPointDay)).currency, lines: sale.lines,
    });
}

export interface ErpWrittenInvoiceInput extends ErpSaleRateInput {
    commandId: string;
    bookId: string;
    /** The period's when absent. Another one states its rate. */
    currency?: string;
    customerId: string;
    /** Every line with its quantity, unit, unit price and, with no VAT, its ground. */
    lines: SaleLine[];
    /** The day the service was completed or, for an advance, the money came. */
    taxPointDay: string;
    issueDay: string;
    dueDay: string;
    paymentChannel: ErpPaymentChannelCode;
    advance?: boolean;
    payToIban?: string | null;
}

/**
 * Write and issue an invoice in one step: the sale is routed as a manual
 * entry of the book and its invoice issued in the same transaction, so a
 * refusal leaves neither. A sale ERP would hold is refused. The same command
 * id again answers with the invoice it made.
 */
export async function writeErpSalesInvoice(ctx: RequestContext, input: ErpWrittenInvoiceInput) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpSalesDocument', input.bookId);
    const commandId = assertErpCommandId(input.commandId);
    if (!isErpRecordId(input.bookId)) throw notFound('Book not found.');
    const lines = cleanLines(input.lines);
    if (!isDetailed(lines)) {
        throw badRequest('An invoice line states its quantity, unit and unit price.', { reason: 'ERP_LINE_DETAILS', field: 'lines', problem: 'QUANTITY' });
    }
    if (!isCalendarDay(input.taxPointDay)) throw badRequest('The tax point is YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field: 'taxPointDay' });
    const ref = `${WRITTEN_REF}${erpFingerprint({ writtenInvoice: commandId }).slice(0, 24)}`;
    return runInTenantContext(ctx, async (db) => {
        const source = await bindWrittenSaleInTx(db, ctx, { bookId: input.bookId, ref, taxPointDay: input.taxPointDay, currency: input.currency, lines });
        return issueInvoiceInTx(db, ctx, {
            commandId, routedSourceId: source.id, lines, customerId: input.customerId, issueDay: input.issueDay, dueDay: input.dueDay,
            paymentChannel: input.paymentChannel, advance: input.advance, payToIban: input.payToIban,
            eurRate: input.eurRate, eurRateDay: input.eurRateDay, eurRateSource: input.eurRateSource,
        }, true);
    });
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
    if (!issueDayAllowed(input.taxPointDay, input.issueDay, input.kind)) {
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
        await lockErpBook(db, invoice.bookId);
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
        const rate = rateOfInvoice(fresh, period.currency);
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
            taxPointDay: input.taxPointDay, issueDay: input.issueDay, dueDay, currency: fresh.currency, rate, customerId: fresh.customerId,
            buyer: fresh.buyerJson as unknown as FrozenBuyer, seller, lines, vatRegistered, channel, outletRef, commandId, commandHash, series, rehearsal,
            payToIban: noteAccount(fresh, input.issueDay), refuseHold: isDetailed(lines),
        });
        return { row, replayed: false };
    });
    return { ...salesDocumentView(outcome.row), replayed: outcome.replayed };
}

// ─── Voids ────────────────────────────────────────────────────────────────

/** Why an issued document can no longer be voided, and a note corrects it instead. */
export type ErpVoidInstead = 'POSTED' | 'HAS_NOTES' | 'PERIOD_NOT_OPEN' | 'REPORTED';

/** The one rule the void asks and the document's page shows, in the order it is asked. */
async function noteInsteadOfVoidInTx(db: PrismaTx, tenantId: string, d: ErpSalesDocumentRow): Promise<ErpVoidInstead | null> {
    if (d.journalId) return 'POSTED';
    // A posting writes its journals before it stamps the document, each
    // under the book's lock (P16.3): a journal already written is a posting.
    const posting = await db.erpSourceEvent.findFirst({
        where: { tenantId, bookId: d.bookId, sourceSystem: ERP_SALES_SOURCE_SYSTEM, sourceId: d.id, journal: { status: { not: 'DISCARDED' } } },
        select: { id: true },
    });
    if (posting) return 'POSTED';
    const note = await db.erpSalesDocument.findFirst({
        where: { tenantId, relatesToDocumentId: d.id, status: { not: 'HELD' } }, select: { id: true },
    });
    if (note) return 'HAS_NOTES';
    const period = await db.erpFiscalPeriod.findFirst({
        where: { tenantId, bookId: d.bookId, periodCode: periodOfDay(dateAsDay(d.taxPointDay)) }, select: { status: true },
    });
    if (period?.status !== 'OPEN') return 'PERIOD_NOT_OPEN';
    return (await reportedInFrozenPackageInTx(db, tenantId, d.bookId, 'SALES_DOCUMENT', d.id)) ? 'REPORTED' : null;
}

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
        await lockErpBook(db, d.bookId);
        const fresh = await readDocument(db, ctx, documentId);
        if (fresh.status === 'VOIDED' && fresh.voidCode === input.voidCode && fresh.version === input.expectedVersion + 1) {
            return { row: fresh, replayed: true };
        }
        if (!ERP_ISSUANCE_ACTIVE) issuancePaused();
        if (fresh.version !== input.expectedVersion) throw erpStaleVersion('sales document', salesDocumentView(fresh));
        if (fresh.status !== 'ISSUED') throw new ConflictError('Only an issued document is voided.', { reason: 'ERP_SALES_DOCUMENT_STATE' });
        const instead = await noteInsteadOfVoidInTx(db, ctx.tenantId, fresh);
        if (instead === 'POSTED') {
            throw new ConflictError('A posted document is corrected by a note, not voided.', { reason: 'ERP_SALES_CORRECT_BY_NOTE' });
        }
        if (instead === 'HAS_NOTES') {
            throw new ConflictError('An invoice with notes is corrected by a note, not voided.', { reason: 'ERP_SALES_CORRECT_BY_NOTE' });
        }
        if (instead === 'PERIOD_NOT_OPEN') {
            throw new ConflictError('A document of a closed period is corrected by a note, not voided.', { reason: 'ERP_SALES_CORRECT_BY_NOTE' });
        }
        if (instead === 'REPORTED') {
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
        const source = row.routedSourceId
            ? await db.erpRoutedSource.findFirst({ where: { tenantId: ctx.tenantId, id: row.routedSourceId }, select: { sourceKind: true } })
            : null;
        await appendRequestAnswer(db, ctx, row, source?.sourceKind);
        return { row, replayed: false };
    });
    return { ...salesDocumentView(outcome.row), replayed: outcome.replayed };
}

// ─── Reads ────────────────────────────────────────────────────────────────

export async function getErpSalesDocument(ctx: RequestContext, documentId: string) {
    await assertErp(ctx, 'view', 'ErpSalesDocument', documentId);
    return runInTenantContext(ctx, async (db) => salesDocumentView(await readDocument(db, ctx, documentId)));
}

const RELATED_MAX = 100;

/** How many later documents are offered as the one issued in its place. */
const REPLACEMENTS_SHOWN = 100;

/** What a voided document's page shows of its cancellation protocol. */
async function cancellationOfInTx(
    db: PrismaTx,
    tenantId: string,
    d: Pick<ErpSalesDocumentRow, 'bookId' | 'kind' | 'number' | 'replacedByDocumentId'>,
) {
    const select = { id: true, documentNumber: true, issueDay: true, buyerJson: true } as const;
    const shown = (r: { id: string; documentNumber: string | null; issueDay: Date; buyerJson: unknown }) => ({
        id: r.id, documentNumber: r.documentNumber, issueDay: dateAsDay(r.issueDay), buyerName: (r.buyerJson as { legalName?: string }).legalName ?? '',
    });
    const replacement = d.replacedByDocumentId
        ? await db.erpSalesDocument.findFirst({ where: { id: d.replacedByDocumentId, tenantId }, select })
        : null;
    // The ones numbered next come first: a wrong document is replaced soon after.
    const later = await db.erpSalesDocument.findMany({
        where: { tenantId, bookId: d.bookId, kind: d.kind, status: 'ISSUED', number: { gt: d.number ?? 0 } },
        select, orderBy: [{ number: 'asc' }, { id: 'asc' }], take: REPLACEMENTS_SHOWN + 1,
    });
    return {
        replacement: replacement && shown(replacement),
        candidates: later.slice(0, REPLACEMENTS_SHOWN).map(shown),
        candidatesTruncated: later.length > REPLACEMENTS_SHOWN,
    };
}

/**
 * One document with what its page shows beside it: the notes made for it, or
 * the invoice it is a note for, its entries in the ledger, and whether a void
 * would still be taken (`voidBlock` null) or why not.
 */
export async function getErpSalesDocumentPage(ctx: RequestContext, documentId: string) {
    await assertErp(ctx, 'view', 'ErpSalesDocument', documentId);
    return runInTenantContext(ctx, async (db) => {
        const d = await readDocument(db, ctx, documentId);
        const related = await db.erpSalesDocument.findMany({
            where: { tenantId: ctx.tenantId, OR: [{ relatesToDocumentId: d.id }, ...(d.relatesToDocumentId ? [{ id: d.relatesToDocumentId }] : [])] },
            select: documentSelect,
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: RELATED_MAX + 1,
        });
        const events = await db.erpSourceEvent.findMany({
            where: { tenantId: ctx.tenantId, bookId: d.bookId, sourceSystem: ERP_SALES_SOURCE_SYSTEM, sourceId: d.id, journal: { status: { not: 'DISCARDED' } } },
            select: { effectType: true, journal: { select: { id: true, number: true, status: true, entryDate: true } } },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            take: 10,
        });
        const voidBlock = d.status !== 'ISSUED' ? 'NOT_ISSUED' as const
            : !ERP_ISSUANCE_ACTIVE ? 'PAUSED' as const
                : await noteInsteadOfVoidInTx(db, ctx.tenantId, d);
        const document = salesDocumentView(d);
        const number = viesNumberOfText(document.buyer.vatNumber);
        return {
            document,
            /** A buyer in another member state: what was known of its number at issue, and now. It decides nothing. */
            vatCheck: number && restsOnNumber(number) ? await vatStandingInTx(db, ctx.tenantId, number, d.issuedAt) : null,
            related: related.slice(0, RELATED_MAX).map(salesDocumentView),
            relatedTruncated: related.length > RELATED_MAX,
            journals: events.map((e) => ({ effectType: e.effectType, id: e.journal.id, number: e.journal.number, status: e.journal.status, entryDate: dateAsDay(e.journal.entryDate) })),
            voidBlock,
            /** A voided document's protocol, and what may be named in its place. */
            cancellation: d.status === 'VOIDED' ? await cancellationOfInTx(db, ctx.tenantId, d) : null,
        };
    });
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
    const { documentNumber, revision, sha256, text, status } = await checkedDocument(ctx, documentId);
    return { documentId, documentNumber, revision, sha256, text, status };
}

/** The document as a PDF in one language, from the same frozen content and only while it still checks out. */
export async function printErpSalesDocument(ctx: RequestContext, documentId: string, locale: DocumentLocale) {
    const d = await checkedDocument(ctx, documentId);
    const bytes = await renderSalesPdf({ content: d.content, issuedAt: d.issuedAt, contentHash: d.contentHash, voided: d.status === 'VOIDED', rehearsal: d.rehearsal, locale });
    return { bytes, fileName: `${d.content.kind.toLowerCase().replace('_', '-')}-${d.documentNumber}-${locale}.pdf` };
}

async function checkedDocument(ctx: RequestContext, documentId: string) {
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
            seller: frozenSeller(d.sellerJson), buyer: d.buyerJson as unknown as FrozenBuyer, lines: d.linesJson as unknown as SaleLine[], vatRegistered: d.vatRegistered,
            paymentChannel: d.paymentChannel, ...(storedRate(d) ?? {}),
        };
        const rehearsal = await isErpRehearsalInTx(db, ctx.tenantId);
        const text = renderSalesDocument(content, d.artifactRevision as SalesLayout, rehearsal);
        const sha256 = renderedSha256(text);
        if (sha256 !== d.artifactSha256 || salesContentHash(content) !== d.contentHash) {
            throw new ConflictError('This document no longer renders as it was issued.', { reason: 'ERP_SALES_ARTIFACT_ALTERED' });
        }
        return { documentNumber: d.documentNumber, revision: d.artifactRevision, sha256, text, status: d.status, content, contentHash: d.contentHash, issuedAt: d.issuedAt ?? d.createdAt, rehearsal };
    });
}

// Shared with the recovery of a document a restore lost (P27), which writes it again as it was.
export {
    abroadFacts, assertVatFits, audit as salesAudit, checkedDocument, issuancePaused, bindWrittenSaleInTx, cleanChannel, cleanDueDay, cleanOutlet, completed, contentOf, documentSelect, isWrittenSaleRef, readBuyer, readDocument,
    readNumbering, readOpenPeriod, readSeller, writeDocument,
    type WriteInput as ErpSalesWriteInput,
};
