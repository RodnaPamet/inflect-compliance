/**
 * What the invoice screens share: the paths they read, how a typed invoice
 * becomes a request, and what each step needs. The figures come from
 * `pricing.ts`, the server's own functions, so what is on screen is what is
 * stored. The checks here only spare a round trip; the server checks again
 * and its refusal is what counts.
 *
 * Client-safe: no server import. `sales.ts` and `books.ts` load a Node
 * module, so their few constants are written here again and a unit test holds
 * them equal.
 */
import type { listErpSalesDocuments, getErpSalesDocumentPage } from '@/app-layer/usecases/erp/sales-documents';
import type { Wire } from './ledger-ui';
import { BILL_CURRENCIES } from './bills-ui';
import { minorAsText } from './ledger';
import {
    ERP_VAT_GROUNDS, EU_COUNTRIES, eurRateMicro, groundBuyerProblem, issueDaysAllowed, lineNetMinor, needsEurRate, priceSale, quantityMicro, saleInEuro,
    unitPriceMicro, type ErpVatGround, type GroundBuyerProblem, type PricedSale, type SaleLine, type SaleRate,
} from './pricing';
import { basisPointsInput, decimalInput } from './purchasing-ui';
import { isOtherMemberStateVat, vatPrefixOfCountry } from './vat/ruleset';

export type InvoicePage = Wire<Awaited<ReturnType<typeof listErpSalesDocuments>>>;
export type InvoiceRow = InvoicePage['items'][number];
export type InvoiceDetail = Wire<Awaited<ReturnType<typeof getErpSalesDocumentPage>>>;
export type InvoiceDocument = InvoiceDetail['document'];
export type VoidBlock = NonNullable<InvoiceDetail['voidBlock']>;
export type InvoiceCancellation = NonNullable<InvoiceDetail['cancellation']>;

export const INVOICE_PAGE_SIZE = 50;
export const INVOICE_STATUSES = ['HELD', 'ISSUED', 'VOIDED'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];
export const INVOICE_KINDS = ['INVOICE', 'CREDIT_NOTE', 'DEBIT_NOTE'] as const;
export type InvoiceKind = (typeof INVOICE_KINDS)[number];
export type NoteKind = Exclude<InvoiceKind, 'INVOICE'>;
export const INVOICE_STATUS_VARIANT = { HELD: 'warning', ISSUED: 'success', VOIDED: 'neutral' } as const;
export const NOTE_REASONS = ['PRICE_CHANGE', 'RETURN', 'DISCOUNT', 'CANCELLATION', 'ERROR_CORRECTION'] as const;
export const VOID_CODES = ['ISSUED_IN_ERROR', 'DUPLICATE', 'NOT_DELIVERED'] as const;

/**
 * The ways of paying a written invoice may name. Cash, a card and a courier's
 * cash need a fiscal receipt, which Inflect does not print, so the server
 * refuses to issue for them.
 */
export const INVOICE_CHANNELS = ['BANK_TRANSFER', 'LICENSED_POSTAL_TRANSFER'] as const;
export type InvoiceChannel = (typeof INVOICE_CHANNELS)[number];

export const statusOf = (value: unknown): InvoiceStatus | undefined => INVOICE_STATUSES.find((s) => s === value);
export const kindOf = (value: unknown): InvoiceKind | undefined => INVOICE_KINDS.find((k) => k === value);

// ─── Paths, relative to the tenant API ────────────────────────────────────

function query(params: Record<string, string | null | undefined>): string {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
    const s = q.toString();
    return s ? `?${s}` : '';
}

export const INVOICES_PATH = '/erp/sales-documents';

export function invoiceListPath(bookId: string, filter: { status?: string | null; kind?: string | null }, cursor?: string | null): string {
    return `${INVOICES_PATH}${query({ bookId, status: statusOf(filter.status), kind: kindOf(filter.kind), limit: String(INVOICE_PAGE_SIZE), cursor })}`;
}

export const invoicePdfPath = (id: string, lang: 'bg' | 'en') => `${INVOICES_PATH}/${id}/pdf?lang=${lang}`;

/** Where a voided document's cancellation protocol is drawn up, and printed once it is. */
export const cancellationPath = (id: string) => `${INVOICES_PATH}/${id}/cancellation-protocol`;
export const cancellationPdfPath = (id: string, lang: 'bg' | 'en') => `${cancellationPath(id)}?lang=${lang}`;

/** Customers for the picker. Naming the book adds each one's VAT number and whether an address is written down. */
export const customerSearchPath = (bookId: string, term: string) => `/erp/customers${query({ status: 'ACTIVE', limit: '50', bookId, q: term.trim() })}`;

// ─── Days and money ───────────────────────────────────────────────────────

export function addDays(day: string, n: number): string {
    const d = new Date(`${day}T00:00:00.000Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
}

/** What an invoice of that day is issued in: the lev until the end of 2025, the euro since. */
export const currencyOn = (day: string): 'BGN' | 'EUR' => (day < '2026-01-01' ? 'BGN' : 'EUR');

/** What an invoice may be issued in since 2026: the euro, or another currency with the euro rate beside it. Never the lev. */
export const INVOICE_CURRENCIES: readonly string[] = BILL_CURRENCIES.filter((c) => c !== 'BGN');

/** A euro rate as it is typed or taken: how many units of the currency one euro is, and the day of that rate. */
export interface RateDraft {
    readonly eurRate: string;
    readonly eurRateDay: string;
    readonly eurRateSource: 'ECB' | 'TYPED';
}

export const NO_RATE: RateDraft = { eurRate: '', eurRateDay: '', eurRateSource: 'TYPED' };

/** How old a rate may be at the tax point, in days; the server holds the same. */
export const RATE_DAYS_BEFORE = 31;

/** The rate as the API takes it, or what is still wrong with it. */
export function rateOf(rate: RateDraft, taxPointDay: string): { rate: SaleRate } | { missing: 'eurRate' | 'eurRateDay' } {
    const eurRate = decimalInput(rate.eurRate);
    if (eurRateMicro(eurRate) === null) return { missing: 'eurRate' };
    const day = rate.eurRateDay;
    if (!day || day > taxPointDay || day < addDays(taxPointDay, -RATE_DAYS_BEFORE)) return { missing: 'eurRateDay' };
    return { rate: { eurRate, eurRateDay: day, eurRateSource: rate.eurRateSource } };
}

/** What a document in another currency comes to in euro; null for one in euro or lev, and until its rate can be read. */
export function euroTotals(lines: readonly Pick<SaleLine, 'netMinor' | 'vatRateBp'>[], currency: string, eurRate: string | null): PricedSale | null {
    if (!needsEurRate(currency) || !eurRate) return null;
    const rate = decimalInput(eurRate);
    return eurRateMicro(rate) === null || lines.length === 0 ? null : saleInEuro(lines, rate);
}

export function invoiceMoney(minor: number, currency: string, locale: string): string {
    return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(Number(minorAsText(minor)));
}

/** A stored decimal as a person of that language types it. */
export const decimalShown = (text: string, locale: string): string => (locale.startsWith('bg') ? text.replace('.', ',') : text);

/** Basis points as a percentage: 2000 is `20`, 1250 is `12.5`. */
export const percentShown = (bp: number, locale: string): string => decimalShown(String(bp / 100), locale);

// ─── The customer ─────────────────────────────────────────────────────────

export interface InvoiceCustomer {
    readonly id: string;
    readonly legalName: string;
    readonly countryCode: string;
    readonly isBusiness: boolean;
    readonly vatNumber: string | null;
    /** Null when nobody has asked yet, which warns of nothing. */
    readonly hasAddress: boolean | null;
}

export interface CustomerRowWire {
    readonly id: string;
    readonly legalName: string;
    readonly partyKind: string;
    readonly countryCode: string;
    readonly facts?: { readonly vatNumber: string | null; readonly hasAddress: boolean };
}

export function customerOfRow(row: CustomerRowWire): InvoiceCustomer {
    return {
        id: row.id, legalName: row.legalName, countryCode: row.countryCode, isBusiness: row.partyKind === 'COMPANY',
        vatNumber: row.facts?.vatNumber ?? null, hasAddress: row.facts?.hasAddress ?? null,
    };
}

/** The buyer an issued document froze, for a note about it. */
export function customerOfDocument(doc: Pick<InvoiceDocument, 'customerId' | 'buyer'>): InvoiceCustomer {
    const b = doc.buyer;
    return { id: doc.customerId, legalName: b.legalName, countryCode: b.countryCode, isBusiness: b.partyKind === 'COMPANY', vatNumber: b.vatNumber, hasAddress: true };
}

const holdsEuVatNumber = (c: InvoiceCustomer): boolean =>
    c.vatNumber !== null && isOtherMemberStateVat(`${vatPrefixOfCountry(c.vatNumber.slice(0, 2))}${c.vatNumber.slice(2)}`);

/**
 * A business outside the EU whose record holds no tax number. The invoice may
 * be issued, but the place of the service rests on the customer being a
 * business, and the record has nowhere to say where the proof is kept.
 */
export const businessProofKeptApart = (c: InvoiceCustomer | null): boolean =>
    c !== null && c.isBusiness && c.hasAddress !== null && c.vatNumber === null && placeGround(c.countryCode) === 'SERVICE_OUTSIDE_EU';

/** Why the lines' grounds do not fit this customer, as the server judges it; null when they do. */
export function customerProblem(lines: readonly SaleLine[], c: InvoiceCustomer): GroundBuyerProblem | null {
    return groundBuyerProblem(lines, { countryCode: c.countryCode, isBusiness: c.isBusiness, euVatNumber: holdsEuVatNumber(c) });
}

// ─── The book ─────────────────────────────────────────────────────────────

export interface PolicyWire { readonly effectiveFrom: string; readonly vatStatus: string; readonly status: string }

/** Whether the book is registered for VAT on a day; null while nothing in force says so. */
export function vatRegisteredOn(policies: readonly PolicyWire[] | undefined, day: string): boolean | null {
    const inForce = (policies ?? []).filter((p) => p.status === 'APPROVED' && p.effectiveFrom <= day)
        .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0];
    return inForce ? inForce.vatStatus === 'REGISTERED' : null;
}

export interface PeriodWire { readonly startsOn: string; readonly endsOn: string; readonly status: string }

/** Whether a day is in an open month: true, false, or null when no such month is known. */
export function dayIsOpen(periods: readonly PeriodWire[] | undefined, day: string): boolean | null {
    const period = periods?.find((p) => p.startsOn <= day && day <= p.endsOn);
    if (!periods) return null;
    return period ? period.status === 'OPEN' : false;
}

// ─── Lines ────────────────────────────────────────────────────────────────

export type VatRateText = '2000' | '900' | '0';

export interface InvoiceLineDraft {
    readonly key: string;
    readonly label: string;
    readonly quantity: string;
    readonly unit: string;
    readonly unitPrice: string;
    readonly discount: string;
    /** Null until a person chooses, so it follows the customer. */
    readonly vatRate: VatRateText | null;
    readonly ground: ErpVatGround | null;
}

/** Pieces, in the language an invoice is issued in here, whatever language its writer reads the page in. */
export const DEFAULT_UNIT = 'бр.';

export function emptyLine(key: string): InvoiceLineDraft {
    return { key, label: '', quantity: '1', unit: DEFAULT_UNIT, unitPrice: '', discount: '', vatRate: null, ground: null };
}

/** The ground a sale to this customer has by where they are; null at home, where the seller's service carries VAT. */
export function placeGround(countryCode: string | null | undefined): 'SERVICE_TO_EU' | 'SERVICE_OUTSIDE_EU' | null {
    if (!countryCode || countryCode === 'BG') return null;
    return EU_COUNTRIES.has(countryCode) ? 'SERVICE_TO_EU' : 'SERVICE_OUTSIDE_EU';
}

export interface VatContext {
    readonly customer: InvoiceCustomer | null;
    /** False when the book charges no VAT at all. */
    readonly registered: boolean;
}

/** The rate and ground of a line: what the person chose, else what fits the customer. */
export function vatOf(line: Pick<InvoiceLineDraft, 'vatRate' | 'ground'>, ctx: VatContext): { rate: VatRateText; ground: ErpVatGround | null } {
    if (!ctx.registered) return { rate: '0', ground: 'NOT_REGISTERED' };
    const place = placeGround(ctx.customer?.countryCode);
    const rate = line.vatRate ?? (place ? '0' : '2000');
    return { rate, ground: rate === '0' ? line.ground ?? place : null };
}

/** Why the lines as typed do not fit the customer, before the rest of the form is filled in. */
export function draftProblem(lines: readonly InvoiceLineDraft[], ctx: VatContext): GroundBuyerProblem | null {
    if (!ctx.customer) return null;
    return customerProblem(lines.map((l) => {
        const { rate, ground } = vatOf(l, ctx);
        return { label: l.label, netMinor: 0, vatRateBp: Number(rate), ...(ground ? { ground } : {}) };
    }), ctx.customer);
}

/** The grounds to choose from, the one that fits the customer first. A registered seller is never "not registered". */
export function groundChoices(customer: InvoiceCustomer | null): ErpVatGround[] {
    const place = placeGround(customer?.countryCode);
    const others = ERP_VAT_GROUNDS.filter((g) => g !== 'NOT_REGISTERED' && g !== place);
    if (place) return [place, ...others];
    // At home the grounds for a customer abroad come last.
    return [...others.filter((g) => g.startsWith('EXEMPT_')), ...others.filter((g) => !g.startsWith('EXEMPT_'))];
}

export type LineMissing = 'label' | 'quantity' | 'unit' | 'unitPrice' | 'discount' | 'ground' | 'lineAmount';

/** A typed line as the API takes it, or the first thing it still needs. */
export function saleLineOf(line: InvoiceLineDraft, ctx: VatContext): { line: SaleLine } | { missing: LineMissing } {
    const label = line.label.trim();
    if (!label) return { missing: 'label' };
    const quantity = decimalInput(line.quantity);
    if (quantityMicro(quantity) === null) return { missing: 'quantity' };
    const unit = line.unit.trim();
    if (!unit) return { missing: 'unit' };
    const unitPrice = decimalInput(line.unitPrice);
    if (unitPriceMicro(unitPrice) === null) return { missing: 'unitPrice' };
    const discountBp = line.discount.trim() === '' ? 0 : basisPointsInput(line.discount);
    if (discountBp === null) return { missing: 'discount' };
    const netMinor = lineNetMinor(quantity, unitPrice, discountBp);
    if (netMinor === null) return { missing: 'lineAmount' };
    const vat = vatOf(line, ctx);
    if (vat.rate === '0' && vat.ground === null) return { missing: 'ground' };
    return {
        line: {
            label, netMinor, vatRateBp: Number(vat.rate), quantity, unit, unitPrice,
            ...(discountBp > 0 ? { discountBp } : {}), ...(vat.ground ? { ground: vat.ground } : {}),
        },
    };
}

/** What one line comes to while it is typed; null until quantity, price and discount can be read. */
export function lineAmount(line: InvoiceLineDraft): number | null {
    const discountBp = line.discount.trim() === '' ? 0 : basisPointsInput(line.discount);
    return discountBp === null ? null : lineNetMinor(decimalInput(line.quantity), decimalInput(line.unitPrice), discountBp);
}

/** The totals of the lines whose figures can be read, as the server prices them. */
export const draftTotals = (lines: readonly InvoiceLineDraft[], ctx: VatContext): PricedSale => priceSale(readableLines(lines, ctx));

/** The lines whose figures can be read so far. */
export function readableLines(lines: readonly InvoiceLineDraft[], ctx: VatContext): SaleLine[] {
    return lines.flatMap((l) => {
        const netMinor = lineAmount(l);
        return netMinor === null ? [] : [{ label: l.label, netMinor, vatRateBp: Number(vatOf(l, ctx).rate) }];
    });
}

/** An invoice's lines to correct, as they were written. A line without its quantity counts as one. */
export function linesOfDocument(lines: InvoiceDocument['lines'], locale: string): InvoiceLineDraft[] {
    return lines.map((l, i) => ({
        key: `line-${i + 1}`,
        label: l.label,
        quantity: decimalShown(l.quantity ?? '1', locale),
        unit: l.unit ?? DEFAULT_UNIT,
        unitPrice: decimalShown(l.unitPrice ?? minorAsText(l.netMinor), locale),
        discount: l.unitPrice !== undefined && l.discountBp ? percentShown(l.discountBp, locale) : '',
        vatRate: String(l.vatRateBp) as VatRateText,
        ground: l.ground ?? null,
    }));
}

// ─── The request ──────────────────────────────────────────────────────────

export interface DocumentDays {
    readonly taxPointDay: string;
    /** Null until a person changes it, so it follows the tax point. */
    readonly issueDay: string | null;
    readonly dueDay: string | null;
}

/** Issued today while the days the law gives allow it, otherwise on the nearest day that they do. */
export function issueDayOf(days: DocumentDays, today: string, kind: InvoiceKind = 'INVOICE'): string {
    if (days.issueDay !== null) return days.issueDay;
    if (!days.taxPointDay) return '';
    const last = addDays(days.taxPointDay, issueDaysAllowed(days.taxPointDay, kind));
    return today < days.taxPointDay ? days.taxPointDay : today > last ? last : today;
}

export const DUE_AFTER_DAYS = 14;

export function dueDayOf(days: DocumentDays, today: string, kind: InvoiceKind = 'INVOICE'): string {
    if (days.dueDay !== null) return days.dueDay;
    const issue = issueDayOf(days, today, kind);
    return issue ? addDays(issue, DUE_AFTER_DAYS) : '';
}

export type InvoiceMissing = LineMissing | 'customer' | 'taxPointDay' | 'issueDay' | 'issueDayRange' | 'dueDay' | 'dueDayEarly' | 'eurRate' | 'eurRateDay' | 'total' | 'noteReason' | 'noteLine' | 'noteBefore';

/** Which form field a missing part belongs to. */
export function fieldOfMissing(missing: InvoiceMissing): string {
    if (missing === 'issueDayRange') return 'issueDay';
    if (missing === 'dueDayEarly') return 'dueDay';
    if (missing === 'noteBefore') return 'taxPointDay';
    if (missing === 'lineAmount' || missing === 'noteLine') return 'unitPrice';
    return missing;
}

export type Built<T> = { readonly ok: true; readonly body: T } | { readonly ok: false; readonly missing: InvoiceMissing; readonly line?: number };

function builtLines(lines: readonly InvoiceLineDraft[], ctx: VatContext): Built<SaleLine[]> {
    const out: SaleLine[] = [];
    for (const [i, draft] of lines.entries()) {
        const read = saleLineOf(draft, ctx);
        if ('missing' in read) return { ok: false, missing: read.missing, line: i + 1 };
        out.push(read.line);
    }
    return priceSale(out).grossMinor > 0 ? { ok: true, body: out } : { ok: false, missing: 'total' };
}

function daysProblem(days: DocumentDays, today: string, kind: InvoiceKind): InvoiceMissing | null {
    if (!days.taxPointDay) return 'taxPointDay';
    const issue = issueDayOf(days, today, kind);
    if (!issue) return 'issueDay';
    if (issue < days.taxPointDay || issue > addDays(days.taxPointDay, issueDaysAllowed(days.taxPointDay, kind))) return 'issueDayRange';
    if (kind === 'CREDIT_NOTE') return null;
    const due = dueDayOf(days, today, kind);
    if (!due) return 'dueDay';
    return due < issue ? 'dueDayEarly' : null;
}

export interface InvoiceDraft extends DocumentDays {
    readonly customer: InvoiceCustomer | null;
    readonly paymentChannel: InvoiceChannel;
    readonly advance: boolean;
    readonly lines: readonly InvoiceLineDraft[];
    /** Another currency than the day's own, with its euro rate. */
    readonly currency?: string;
    readonly rate?: RateDraft;
}

export interface InvoiceBody {
    readonly bookId: string;
    readonly customerId: string;
    readonly lines: SaleLine[];
    readonly taxPointDay: string;
    readonly issueDay: string;
    readonly dueDay: string;
    readonly paymentChannel: InvoiceChannel;
    readonly advance: boolean;
    readonly payToIban?: string;
    readonly currency?: string;
    readonly eurRate?: string;
    readonly eurRateDay?: string;
    readonly eurRateSource?: SaleRate['eurRateSource'];
}

export function invoiceBody(draft: InvoiceDraft, opts: { bookId: string; today: string; registered: boolean; payToIban: string | null }): Built<InvoiceBody> {
    if (!draft.customer) return { ok: false, missing: 'customer' };
    const wrongDay = daysProblem(draft, opts.today, 'INVOICE');
    if (wrongDay) return { ok: false, missing: wrongDay };
    const foreign = draft.currency !== undefined && needsEurRate(draft.currency);
    const rate = foreign ? rateOf(draft.rate ?? NO_RATE, draft.taxPointDay) : null;
    if (rate && 'missing' in rate) return { ok: false, missing: rate.missing };
    const lines = builtLines(draft.lines, { customer: draft.customer, registered: opts.registered });
    if (!lines.ok) return lines;
    return {
        ok: true,
        body: {
            bookId: opts.bookId, customerId: draft.customer.id, lines: lines.body, taxPointDay: draft.taxPointDay,
            issueDay: issueDayOf(draft, opts.today), dueDay: dueDayOf(draft, opts.today), paymentChannel: draft.paymentChannel, advance: draft.advance,
            ...(opts.payToIban && draft.paymentChannel === 'BANK_TRANSFER' ? { payToIban: opts.payToIban } : {}),
            ...(rate ? { currency: draft.currency, ...rate.rate } : {}),
        },
    };
}

export interface NoteDraft extends DocumentDays {
    readonly kind: NoteKind;
    readonly noteReason: string | null;
    readonly paymentChannel: InvoiceChannel;
    readonly lines: readonly InvoiceLineDraft[];
}

export interface NoteBody {
    readonly kind: NoteKind;
    readonly noteReason: string;
    readonly lines: SaleLine[];
    readonly taxPointDay: string;
    readonly issueDay: string;
    readonly dueDay?: string;
    readonly paymentChannel: InvoiceChannel;
}

export function noteBody(draft: NoteDraft, opts: { invoice: Pick<InvoiceDocument, 'customerId' | 'buyer' | 'taxPointDay'>; today: string; registered: boolean }): Built<NoteBody> {
    if (!draft.noteReason) return { ok: false, missing: 'noteReason' };
    const wrongDay = daysProblem(draft, opts.today, draft.kind);
    if (wrongDay) return { ok: false, missing: wrongDay };
    if (draft.taxPointDay < opts.invoice.taxPointDay) return { ok: false, missing: 'noteBefore' };
    const lines = builtLines(draft.lines, { customer: customerOfDocument(opts.invoice), registered: opts.registered });
    if (!lines.ok) return lines;
    const low = lines.body.findIndex((l) => l.netMinor < 1);
    if (low >= 0) return { ok: false, missing: 'noteLine', line: low + 1 };
    return {
        ok: true,
        body: {
            kind: draft.kind, noteReason: draft.noteReason, lines: lines.body, taxPointDay: draft.taxPointDay, issueDay: issueDayOf(draft, opts.today, draft.kind),
            ...(draft.kind === 'DEBIT_NOTE' ? { dueDay: dueDayOf(draft, opts.today, draft.kind) } : {}), paymentChannel: draft.paymentChannel,
        },
    };
}

/** The way of paying an invoice named, when a note may name it too. */
export const noteChannel = (channel: string): InvoiceChannel => INVOICE_CHANNELS.find((c) => c === channel) ?? 'BANK_TRANSFER';

// ─── Posting ──────────────────────────────────────────────────────────────

export interface PostingAccount { readonly code: string; readonly label: string; readonly controlKind: string }

/** The account to begin with: the one the Bulgarian chart uses for it, else the only one there is. */
export function accountChoice(accounts: readonly PostingAccount[], controlKind: 'RECEIVABLE' | 'VAT' | 'NONE', preferred: readonly string[]): string | null {
    const fits = accounts.filter((a) => a.controlKind === controlKind);
    for (const code of preferred) if (fits.some((a) => a.code === code)) return code;
    return fits.length === 1 ? fits[0].code : null;
}

export const RECEIVABLE_CODES = ['411'];
export const REVENUE_CODES = ['703'];
export const OUTPUT_VAT_CODES = ['4532'];
/** Customers' advances, then income of later periods. */
export const accrualCodes = (advance: boolean) => (advance ? ['412', '751'] : ['751', '412']);

export interface PostDraft {
    readonly receivableAccount: string | null;
    readonly revenueAccount: string | null;
    readonly vatAccount: string | null;
    readonly accrualAccount: string | null;
    /** Null: the income belongs to the tax point's own month. */
    readonly recognitionDay: string | null;
}

export const needsVatAccount = (doc: Pick<InvoiceDocument, 'vatMinor'>) => doc.vatMinor > 0;
export const needsAccrual = (doc: Pick<InvoiceDocument, 'advance' | 'taxPointDay'>, recognitionDay: string | null) =>
    doc.advance || (recognitionDay !== null && recognitionDay !== doc.taxPointDay);

export type PostMissing = 'receivableAccount' | 'revenueAccount' | 'vatAccount' | 'accrualAccount' | 'recognitionDay' | 'accrualSame';

export function postBody(draft: PostDraft, doc: Pick<InvoiceDocument, 'version' | 'vatMinor' | 'advance' | 'taxPointDay'>) {
    const missing = (m: PostMissing) => ({ ok: false as const, missing: m });
    if (!draft.receivableAccount) return missing('receivableAccount');
    if (!draft.revenueAccount) return missing('revenueAccount');
    if (needsVatAccount(doc) && !draft.vatAccount) return missing('vatAccount');
    if (draft.recognitionDay === '') return missing('recognitionDay');
    const accrual = needsAccrual(doc, draft.recognitionDay);
    if (accrual && !draft.accrualAccount) return missing('accrualAccount');
    if (accrual && draft.accrualAccount === draft.revenueAccount) return missing('accrualSame');
    return {
        ok: true as const,
        body: {
            expectedVersion: doc.version, receivableAccount: draft.receivableAccount, revenueAccount: draft.revenueAccount,
            ...(needsVatAccount(doc) && draft.vatAccount ? { vatAccount: draft.vatAccount } : {}),
            ...(accrual && draft.accrualAccount ? { accrualAccount: draft.accrualAccount } : {}),
            ...(draft.recognitionDay && draft.recognitionDay !== doc.taxPointDay ? { recognitionDay: draft.recognitionDay } : {}),
        },
    };
}

// ─── What a refusal links to ──────────────────────────────────────────────

/** Where a refusal is put right, when it is not on this form. */
export function placeToFix(reason: string | null): 'setup' | 'customer' | null {
    switch (reason) {
        case 'ERP_SALES_SELLER_DETAILS':
        case 'ERP_INVOICE_IBAN_MISSING':
        case 'ERP_NO_ROUTE':
        case 'ERP_POLICY_MISSING':
        case 'ERP_SERIES_MISSING':
        case 'ERP_PERIOD_NOT_OPEN':
            return 'setup';
        case 'ERP_SALES_BUYER_ADDRESS':
        case 'ERP_CUSTOMER_INACTIVE':
            return 'customer';
        default:
            return null;
    }
}

const PLAIN_REFUSALS: ReadonlySet<string> = new Set([
    'ERP_SALES_SELLER_DETAILS', 'ERP_SALES_BUYER_ADDRESS', 'ERP_CUSTOMER_INACTIVE', 'ERP_PERIOD_NOT_OPEN', 'ERP_PERIOD_CLOSED', 'ERP_POLICY_MISSING',
    'ERP_SERIES_MISSING', 'ERP_SERIES_EXHAUSTED', 'ERP_SALES_VAT_NOT_REGISTERED', 'ERP_SALES_ISSUE_DAY', 'ERP_BOOK_ARCHIVED', 'ERP_NO_ROUTE',
    'ERP_SOURCE_NOT_NATIVE', 'ERP_SOURCE_NOT_ISSUABLE', 'ERP_ROUTING_PAUSED', 'ERP_ISSUANCE_PAUSED', 'ERP_SALES_COMMAND_REUSED',
    'ERP_SALES_NOTE_TARGET', 'ERP_SALES_NOTE_CURRENCY', 'ERP_SALES_CREDIT_EXCEEDS', 'ERP_SALES_DOCUMENT_STATE', 'ERP_SALES_CORRECT_BY_NOTE',
    'ERP_STALE_VERSION', 'ERP_ACCOUNT_UNKNOWN', 'ERP_ACCOUNT_NOT_POSTABLE', 'ERP_POSTING_ACCOUNT_ROLE', 'ERP_POSTING_VAT_ACCOUNT_MISSING',
    'ERP_POSTING_ACCRUAL_ACCOUNT_MISSING', 'ERP_CASH_BOX_ACCOUNT', 'ERP_CONTROL_ACCOUNT_PROTECTED', 'ERP_POSTING_PAUSED', 'ERP_SOURCE_PAYLOAD_CHANGED',
    'ERP_INVOICE_IBAN_MISSING', 'ERP_INVOICE_RATE_NEEDED', 'ERP_INVOICE_RATE_NOT_PUBLISHED', 'ERP_SOURCE_CURRENCY', 'ERP_SALES_PRIVATE_BUYER_ABROAD',
    'ERP_SALES_GOODS_ABROAD', 'ERP_SALES_CASH_OR_CARD',
]);
const FIELDS_WORDED: ReadonlySet<string> = new Set([
    'lines', 'taxPointDay', 'issueDay', 'dueDay', 'payToIban', 'paymentChannel', 'noteReason', 'receivableAccount', 'revenueAccount', 'vatAccount', 'accrualAccount',
    'recognitionDay', 'currency', 'eurRate', 'eurRateDay',
]);
const LINE_PROBLEMS: ReadonlySet<string> = new Set(['QUANTITY', 'UNIT', 'UNIT_PRICE', 'DISCOUNT', 'NET_DIFFERS', 'GROUND_MISSING', 'GROUND_NOT_EXPECTED']);
const GROUND_PROBLEMS: ReadonlySet<string> = new Set([
    'REGISTRATION', 'GROUND_FOR_ANOTHER_COUNTRY', 'BUYER_NOT_A_BUSINESS', 'EU_VAT_NUMBER_MISSING', 'GOODS_ABROAD',
]);
export const HOLD_CODES = ['PAYMENT_UNCLASSIFIED', 'FISCAL_RECEIPT_CHANNEL_OFF', 'OUTLET_UNCLASSIFIED', 'CROSS_BORDER_UNSUPPORTED'] as const;
export const holdCodeOf = (value: unknown): (typeof HOLD_CODES)[number] | null => HOLD_CODES.find((h) => h === value) ?? null;

/** The sentence that says a refusal, under `erp.invoices`; null leaves the server's own. */
export function invoiceRefusalKey(reason: string | null | undefined, details: Readonly<Record<string, unknown>> | null | undefined): string | null {
    if (!reason) return null;
    const named = (value: unknown, known: ReadonlySet<string>) => (typeof value === 'string' && known.has(value) ? value : null);
    if (reason === 'ERP_FIELD_INVALID') {
        const field = named(details?.field, FIELDS_WORDED);
        return field && `erp.invoices.fieldRefused.${field}`;
    }
    if (reason === 'ERP_LINE_DETAILS') {
        const problem = named(details?.problem, LINE_PROBLEMS);
        return problem && `erp.invoices.lineRefused.${problem}`;
    }
    if (reason === 'ERP_SALES_GROUND') {
        const problem = named(details?.problem, GROUND_PROBLEMS);
        return problem && `erp.invoices.groundProblem.${problem}`;
    }
    if (reason === 'ERP_SALES_WOULD_BE_HELD') {
        const hold = holdCodeOf(details?.holdCode);
        return hold && `erp.invoices.hold.${hold}`;
    }
    return PLAIN_REFUSALS.has(reason) ? `erp.invoices.refusal.${reason}` : null;
}
