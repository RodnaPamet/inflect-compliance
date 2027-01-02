/**
 * The pure rules of ERP sales issuance (Inflect Business P16.1): the fiscal
 * treatment a settlement channel implies, why a sale is held, the ten-digit
 * document number, what a note may correct, and the frozen content's hash and
 * rendering. Nothing here reads a database.
 *
 * Fiscal treatment follows the actual settlement mechanism (Наредба Н-18): a
 * bank credit transfer and a licensed postal money transfer need no fiscal
 * receipt; cash, a card and cash a courier collects do, and a refund of one
 * needs a storno receipt. A commercial invoice alone never proves the fiscal
 * treatment, and an invoice number is never a receipt number.
 */
import { createHash } from 'crypto';
import { canonicalJson } from '@/lib/canonical-json';
import { markedText } from './cutover/test-mark';
import { groundBuyerProblem, ibanRequired, isDetailed, issueDaysAllowed, priceSale, saleInEuro, type SaleLine, type SaleRate } from './pricing';
import { groundTextOn } from './ground-text';

export type ErpSalesKind = 'INVOICE' | 'DEBIT_NOTE' | 'CREDIT_NOTE';
export type ErpPaymentChannelCode =
    | 'BANK_TRANSFER'
    | 'LICENSED_POSTAL_TRANSFER'
    | 'CASH'
    | 'CARD'
    | 'COURIER_CASH'
    | 'NOT_CLASSIFIED';
export type ErpFiscalTreatmentCode = 'NO_RECEIPT' | 'FISCAL_RECEIPT' | 'STORNO_RECEIPT' | 'NOT_CLASSIFIED';

export const ERP_PAYMENT_CHANNELS: readonly ErpPaymentChannelCode[] = [
    'BANK_TRANSFER', 'LICENSED_POSTAL_TRANSFER', 'CASH', 'CARD', 'COURIER_CASH', 'NOT_CLASSIFIED',
];

/** Closed reasons a note gives. */
export const ERP_NOTE_REASONS = ['PRICE_CHANGE', 'RETURN', 'DISCOUNT', 'CANCELLATION', 'ERROR_CORRECTION'] as const;
/** Closed reasons a void gives. */
export const ERP_VOID_CODES = ['ISSUED_IN_ERROR', 'DUPLICATE', 'NOT_DELIVERED'] as const;

/** Why a sale is held rather than issued. */
export type ErpSaleHoldCode =
    | 'PAYMENT_UNCLASSIFIED'
    | 'FISCAL_RECEIPT_CHANNEL_OFF'
    | 'OUTLET_UNCLASSIFIED'
    | 'CROSS_BORDER_UNSUPPORTED';

/** The fiscal treatment a channel implies for a document of a kind. */
export function fiscalTreatmentOf(channel: ErpPaymentChannelCode, kind: ErpSalesKind): ErpFiscalTreatmentCode {
    switch (channel) {
        case 'BANK_TRANSFER':
        case 'LICENSED_POSTAL_TRANSFER':
            return 'NO_RECEIPT';
        case 'CASH':
        case 'CARD':
        case 'COURIER_CASH':
            return kind === 'CREDIT_NOTE' ? 'STORNO_RECEIPT' : 'FISCAL_RECEIPT';
        default:
            return 'NOT_CLASSIFIED';
    }
}

/**
 * Why a sale must be held, or null when ERP may issue it. Checked in this
 * order: an unclassified settlement, a receipt channel (with its outlet
 * named or not) while the channels are off, then a buyer outside Bulgaria:
 * only a service to a business there is issued, each line naming the ground
 * for charging no VAT. Goods sent abroad are not supported.
 */
export function saleHoldFor(input: {
    readonly channel: ErpPaymentChannelCode;
    readonly kind: ErpSalesKind;
    readonly outletRef: string | null;
    readonly buyerCountry: string;
    readonly receiptChannelsActive: boolean;
    /** What the lines say and who buys. Absent: a buyer abroad is held. */
    readonly abroad?: { readonly lines: readonly SaleLine[]; readonly isBusiness: boolean; readonly euVatNumber: boolean };
}): ErpSaleHoldCode | null {
    const treatment = fiscalTreatmentOf(input.channel, input.kind);
    if (treatment === 'NOT_CLASSIFIED') return 'PAYMENT_UNCLASSIFIED';
    if (treatment !== 'NO_RECEIPT') {
        if (!input.outletRef) return 'OUTLET_UNCLASSIFIED';
        if (!input.receiptChannelsActive) return 'FISCAL_RECEIPT_CHANNEL_OFF';
    }
    if (input.buyerCountry === 'BG') return null;
    const { abroad } = input;
    if (!abroad || groundBuyerProblem(abroad.lines, { countryCode: input.buyerCountry, ...abroad }) !== null) return 'CROSS_BORDER_UNSUPPORTED';
    return null;
}

/** The ten-character document number: the prefix, then the number, zero-padded. */
export function formatDocumentNumber(prefix: string, n: number): string | null {
    if (!/^[A-Z0-9]{0,9}$/.test(prefix) || !Number.isSafeInteger(n) || n < 1) return null;
    const digits = String(n);
    if (prefix.length + digits.length > 10) return null;
    return prefix + digits.padStart(10 - prefix.length, '0');
}

/**
 * The next number a book gives: one past the last given, or the series'
 * next number when the policy moved it on. Never a number already given, nor
 * one up to the floor: those stand on documents ERP's own records do not hold,
 * the former system's or ones lost in a database restore.
 */
export function nextDocumentNumber(lastGiven: number | null, seriesNext: number, floor = 0): number {
    return Math.max((lastGiven ?? 0) + 1, seriesNext, floor + 1);
}

/** A calendar day `n` days after `day` (UTC arithmetic on days). */
export function addDays(day: string, n: number): string {
    return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** Whether a day is the tax point or one of the days the VAT Act gives after it. */
export function issueDayAllowed(taxPointDay: string, issueDay: string, kind: ErpSalesKind = 'INVOICE'): boolean {
    const t = Date.parse(`${taxPointDay}T00:00:00Z`);
    const i = Date.parse(`${issueDay}T00:00:00Z`);
    if (!Number.isFinite(t) || !Number.isFinite(i)) return false;
    const days = (i - t) / 86_400_000;
    return days >= 0 && days <= issueDaysAllowed(taxPointDay, kind);
}

export interface NoteHistory {
    readonly kind: 'DEBIT_NOTE' | 'CREDIT_NOTE';
    readonly lines: readonly SaleLine[];
}

/**
 * Whether a credit note fits: per VAT rate, what it credits is at most the
 * invoice's net plus every debit note, less every earlier credit note. A
 * debit note always fits.
 */
export function creditNoteExceeds(invoice: readonly SaleLine[], history: readonly NoteHistory[], credit: readonly SaleLine[]): number[] {
    const room = new Map<number, number>();
    const add = (lines: readonly SaleLine[], sign: number) => {
        for (const l of lines) room.set(l.vatRateBp, (room.get(l.vatRateBp) ?? 0) + sign * l.netMinor);
    };
    add(invoice, 1);
    for (const h of history) add(h.lines, h.kind === 'DEBIT_NOTE' ? 1 : -1);
    const asked = new Map<number, number>();
    for (const l of credit) asked.set(l.vatRateBp, (asked.get(l.vatRateBp) ?? 0) + l.netMinor);
    return [...asked.entries()].filter(([rate, net]) => net > (room.get(rate) ?? 0)).map(([rate]) => rate).sort((a, b) => b - a);
}

/** The buyer as frozen on a document. */
export interface FrozenBuyer {
    readonly customerNumber: number;
    readonly legalName: string;
    readonly partyKind: 'COMPANY' | 'PERSON';
    readonly countryCode: string;
    readonly vatNumber: string | null;
    readonly companyNumber: string | null;
    /** On a document of layout 2. */
    readonly address?: string;
}

/** The seller as the book names it. */
export interface FrozenSeller {
    readonly entityLabel: string;
    readonly taxpayerId: string;
    readonly vatNumber: string | null;
    /** On a document of layout 2: the registered address, and the account the buyer pays into. From July 2028 every layout names the account. */
    readonly address?: string;
    readonly iban?: string;
}

/** The content a sales document freezes, as hashed and rendered. The rate is there only on a document of another currency. */
export interface SalesContent extends Partial<SaleRate> {
    readonly kind: ErpSalesKind;
    readonly advance: boolean;
    readonly documentNumber: string | null;
    readonly relatesToNumber: string | null;
    readonly noteReason: string | null;
    readonly taxPointDay: string;
    readonly issueDay: string;
    readonly dueDay: string | null;
    readonly currency: string;
    readonly seller: FrozenSeller;
    readonly buyer: FrozenBuyer;
    readonly lines: readonly SaleLine[];
    readonly vatRegistered: boolean;
    readonly paymentChannel: ErpPaymentChannelCode;
}

/** The layouts a document may render in. 2 states everything ЗДДС чл. 114 lists. */
export const SALES_LAYOUT_PLAIN = 1;
export const SALES_LAYOUT_FULL = 2;
export type SalesLayout = typeof SALES_LAYOUT_PLAIN | typeof SALES_LAYOUT_FULL;

/** The layout a document is written in: full once every line states its details. */
export function layoutFor(lines: readonly SaleLine[]): SalesLayout {
    return isDetailed(lines) ? SALES_LAYOUT_FULL : SALES_LAYOUT_PLAIN;
}

/** SHA-256 of a document's frozen content. */
export function salesContentHash(c: SalesContent): string {
    return createHash('sha256').update(canonicalJson({ domain: 'inflect-erp-sales-document/1', ...c }), 'utf8').digest('hex');
}

const TITLE: Record<ErpSalesKind, string> = { INVOICE: 'ФАКТУРА / INVOICE', DEBIT_NOTE: 'ДЕБИТНО ИЗВЕСТИЕ / DEBIT NOTE', CREDIT_NOTE: 'КРЕДИТНО ИЗВЕСТИЕ / CREDIT NOTE' };

function money(minor: number): string {
    const sign = minor < 0 ? '-' : '';
    const abs = Math.abs(minor);
    return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** What a document of another currency says in euro: the rate with its day and source, and the base and VAT at it. */
function euroLines(c: SalesContent): string[] {
    if (!c.eurRate) return [];
    const source = c.eurRateSource === 'ECB' ? 'ЕЦБ / ECB' : 'въведен / typed';
    const euro = saleInEuro(c.lines, c.eurRate);
    return [
        `Курс / Rate: 1 EUR = ${c.eurRate} ${c.currency} (${c.eurRateDay}, ${source})`,
        ...euro.byRate.map((r) => `В евро / In euro ${r.vatRateBp / 100}%: основа / net ${money(r.netMinor)} EUR | ДДС / VAT ${money(r.vatMinor)} EUR`),
    ];
}

/** A line of layout 2: what was sold, how much of it, at what price, and why no VAT is charged. */
function fullLine(l: SaleLine, currency: string, issueDay: string): string {
    const discount = l.discountBp ? ` | отстъпка / discount ${l.discountBp / 100}%` : '';
    const ground = l.ground ? ` | ${groundTextOn(l.ground, issueDay).bg}` : '';
    return `${l.label} | ${l.quantity} ${l.unit} x ${l.unitPrice} ${currency}${discount} | ${money(l.netMinor)} ${currency} | ДДС ${l.vatRateBp / 100}%${ground}`;
}

/**
 * The rendered document (artifact revision 1 or 2): plain UTF-8 text built only
 * from the frozen content, so rendering it again, after a lost response or
 * from another session, gives the same bytes and the same hash. Rendering
 * writes nothing. A rehearsal's document says at both ends that it is a test.
 */
export function renderSalesDocument(c: SalesContent, layout: SalesLayout = SALES_LAYOUT_PLAIN, rehearsal = false): string {
    const priced = priceSale(c.lines);
    const full = layout === SALES_LAYOUT_FULL;
    const out: string[] = [];
    out.push(`${TITLE[c.kind]}${c.advance ? ' (АВАНСОВО ПЛАЩАНЕ / ADVANCE)' : ''}`);
    out.push(`No ${c.documentNumber ?? '-'}`);
    if (c.relatesToNumber) out.push(`Към фактура / Relates to invoice: ${c.relatesToNumber} (${c.noteReason ?? '-'})`);
    out.push(`Дата на издаване / Issued: ${c.issueDay}`);
    out.push(`Данъчно събитие / Tax point: ${c.taxPointDay}`);
    if (c.dueDay) out.push(`Падеж / Due: ${c.dueDay}`);
    out.push('');
    out.push(`Доставчик / Supplier: ${c.seller.entityLabel}, ЕИК ${c.seller.taxpayerId}${c.seller.vatNumber ? `, ДДС ${c.seller.vatNumber}` : ''}`);
    out.push(`Получател / Buyer: ${c.buyer.legalName} (${c.buyer.countryCode})${c.buyer.companyNumber ? `, ЕИК ${c.buyer.companyNumber}` : ''}${c.buyer.vatNumber ? `, ДДС ${c.buyer.vatNumber}` : ''}`);
    if (full) out.push(`Адрес на доставчика / Supplier address: ${c.seller.address ?? '-'}`, `Адрес на получателя / Buyer address: ${c.buyer.address ?? '-'}`);
    out.push('');
    for (const [i, l] of c.lines.entries()) {
        out.push(full ? `${i + 1}. ${fullLine(l, c.currency, c.issueDay)}` : `${i + 1}. ${l.label} | ${money(l.netMinor)} ${c.currency} | ДДС ${l.vatRateBp / 100}%`);
    }
    out.push('');
    for (const r of priced.byRate) out.push(`Основа ${r.vatRateBp / 100}% / Net: ${money(r.netMinor)} | ДДС / VAT: ${money(r.vatMinor)}`);
    out.push(`Общо / Total: ${money(priced.grossMinor)} ${c.currency}`, ...euroLines(c));
    if (!c.vatRegistered) out.push('Доставчикът не е регистриран по ЗДДС / Supplier not VAT-registered');
    out.push(`Плащане / Payment: ${c.paymentChannel}`);
    if (c.seller.iban && (full || ibanRequired(c.issueDay))) out.push(`IBAN: ${c.seller.iban}`);
    return markedText(`${out.join('\n')}\n`, rehearsal);
}

/** SHA-256 of the rendered bytes. */
export function renderedSha256(text: string): string {
    return createHash('sha256').update(text, 'utf8').digest('hex');
}
