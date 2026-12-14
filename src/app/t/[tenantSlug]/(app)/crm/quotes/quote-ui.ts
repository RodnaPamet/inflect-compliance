/**
 * What the CRM quote screens share (Inflect Business P06.3c): the shapes a
 * server page hands its client (the API's JSON: dates as ISO strings), the
 * closed lists a person picks from, how money is shown, and the estimate a
 * form shows while the person types.
 *
 * The server prices every revision; the estimate here runs the same pure
 * pricing (`@/lib/crm/quote-pricing`) so what the form shows is what the
 * server will store, and the page then shows the server's figures.
 *
 * Pure, so a server page and a client island import the same shapes.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import { parsePercentToBp, priceQuote, type PricedQuote, type QuotePricingFailure } from '@/lib/crm/quote-pricing';
import { formatMinorAsDecimal } from '@/lib/crm/money';
import type { CrmQuoteDetail, CrmQuoteRevisionSummary, CrmQuoteView } from '@/app-layer/usecases/crm/quotes';
import type { CrmQuoteDocumentLinkView } from '@/app-layer/usecases/crm/quote-documents';
import type { CrmQuotePresentationView } from '@/app-layer/usecases/crm/quote-presentations';

/** A server value as the API sends it: every `Date` an ISO string. */
export type Wire<T> = T extends Date
    ? string
    : T extends readonly (infer U)[]
      ? Wire<U>[]
      : T extends object
        ? { [K in keyof T]: Wire<T[K]> }
        : T;

export type QuoteDetailWire = Wire<CrmQuoteDetail>;
export type QuoteViewWire = Wire<CrmQuoteView>;
export type QuoteRevisionSummaryWire = Wire<CrmQuoteRevisionSummary>;
export type QuoteLinkWire = Wire<CrmQuoteDocumentLinkView>;
export type QuotePresentationWire = Wire<CrmQuotePresentationView>;

/** A server value as the API would send it. */
export function toWire<T>(value: T): Wire<T> {
    return JSON.parse(JSON.stringify(value)) as Wire<T>;
}

// ─── Closed lists (each held to the server's own by a unit test) ───────────

export const QUOTE_STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'PRESENTED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'SUPERSEDED'] as const;
export type QuoteStatusValue = (typeof QUOTE_STATUSES)[number];

export const QUOTE_STATUS_VARIANT: Record<QuoteStatusValue, StatusBadgeVariant> = {
    DRAFT: 'neutral',
    PENDING_APPROVAL: 'warning',
    APPROVED: 'info',
    PRESENTED: 'info',
    ACCEPTED: 'success',
    DECLINED: 'neutral',
    EXPIRED: 'neutral',
    SUPERSEDED: 'neutral',
};

export const QUOTE_RETURN_REASON_VALUES = ['DISCOUNT_TOO_HIGH', 'PRICING_ERROR', 'TERMS', 'BUYER_DETAILS', 'OTHER'] as const;
export const QUOTE_DECLINE_REASON_VALUES = ['PRICE', 'TIMING', 'COMPETITOR', 'SCOPE', 'NO_DECISION', 'OTHER'] as const;
export const QUOTE_ACCEPTANCE_METHOD_VALUES = ['SIGNED_DOCUMENT', 'EMAIL', 'PURCHASE_ORDER', 'VERBAL', 'OTHER'] as const;
export const QUOTE_PRESENTATION_CHANNEL_VALUES = ['IN_PERSON', 'EMAIL', 'POST', 'PHONE', 'LINK', 'OTHER'] as const;
export const QUOTE_DOCUMENT_LOCALES = ['bg', 'en'] as const;
export type QuoteDocumentLocaleValue = (typeof QUOTE_DOCUMENT_LOCALES)[number];

/** The decisions a person asks for from a dialog: each needs more than a click. */
export type QuoteDialogDecision = 'RETURN' | 'DECLINE' | 'ACCEPT';

// ─── Money ──────────────────────────────────────────────────────────────────

/** Decimal text in major units (`"4800.00"`) in the reader's locale, with the currency's own digits. */
export function formatQuoteMoney(amount: string, currency: string, locale: string): string {
    const text = /^-?\d+(\.\d+)?$/.test(amount) ? (amount as `${number}`) : ('0' as `${number}`);
    try {
        return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(text);
    } catch {
        return `${amount} ${currency}`;
    }
}

/** Minor units in the reader's locale. */
export function formatQuoteMinor(minor: number, currency: string, locale: string): string {
    return formatQuoteMoney(formatMinorAsDecimal(minor, currency), currency, locale);
}

// ─── The form's lines and their estimate ────────────────────────────────────

/** One line as the person types it: every number is text, as the API takes it. */
export interface QuoteLineDraft {
    /** A key for the row on screen only. */
    key: string;
    productId: string | null;
    /** The product's name, shown beside the picker. */
    productName: string | null;
    /** The product's price, the list price a discount is measured from. */
    listUnitPrice: string | null;
    lineLabel: string;
    unitLabel: string;
    quantity: string;
    unitPrice: string;
    discountPercent: string;
    taxRatePercent: string;
}

/** Decimal text as the person may type it: a comma is a decimal point, spaces are dropped. */
export function decimalText(raw: string): string {
    return raw.trim().replace(/\s+/g, '').replace(',', '.');
}

/** The body of one line, as the API takes it; a product line leaves out what the product supplies when unchanged. */
export function lineBody(line: QuoteLineDraft): Record<string, string> {
    const body: Record<string, string> = { quantity: decimalText(line.quantity) };
    if (line.productId) body.productId = line.productId;
    if (line.lineLabel.trim()) body.lineLabel = line.lineLabel.trim();
    if (line.unitLabel.trim()) body.unitLabel = line.unitLabel.trim();
    if (line.unitPrice.trim()) body.unitPrice = decimalText(line.unitPrice);
    if (line.discountPercent.trim()) body.discountPercent = decimalText(line.discountPercent);
    if (line.taxRatePercent.trim()) body.taxRatePercent = decimalText(line.taxRatePercent);
    return body;
}

export type QuoteEstimate =
    | { ok: true; quote: PricedQuote }
    | { ok: false; reason: QuotePricingFailure | 'DISCOUNT_FORMAT' | 'TAX_RATE_FORMAT'; line?: number };

/**
 * The revision the server would price from these lines, by the same pure
 * pricing. A line with no rate takes `defaultTaxRatePercent`, as the server
 * does for a line of its own (a product line takes the product's rate, which
 * the form copies in when the product is picked).
 */
export function estimateQuote(
    lines: readonly QuoteLineDraft[],
    currency: string,
    basis: 'NET' | 'GROSS',
    defaultTaxRatePercent: string,
): QuoteEstimate {
    const priced = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const discountBp = line.discountPercent.trim() ? parsePercentToBp(decimalText(line.discountPercent)) : 0;
        if (discountBp === null) return { ok: false, reason: 'DISCOUNT_FORMAT', line: i };
        const rateText = line.taxRatePercent.trim() ? decimalText(line.taxRatePercent) : defaultTaxRatePercent;
        const taxRateBp = parsePercentToBp(rateText);
        if (taxRateBp === null) return { ok: false, reason: 'TAX_RATE_FORMAT', line: i };
        priced.push({
            quantity: decimalText(line.quantity),
            unitPrice: decimalText(line.unitPrice || line.listUnitPrice || ''),
            discountBp,
            taxRateBp,
            listUnitPrice: line.productId ? line.listUnitPrice : null,
        });
    }
    return priceQuote(priced, currency, basis);
}

/** A key for a new row on screen. */
export function newLineKey(): string {
    const c = globalThis.crypto;
    if (c && typeof c.randomUUID === 'function') return c.randomUUID();
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** An empty line of its own. */
export function emptyLine(): QuoteLineDraft {
    return {
        key: newLineKey(),
        productId: null,
        productName: null,
        listUnitPrice: null,
        lineLabel: '',
        unitLabel: '',
        quantity: '1',
        unitPrice: '',
        discountPercent: '',
        taxRatePercent: '',
    };
}

/** The lines of a stored revision, ready to change into the next one. */
export function linesOfRevision(revision: QuoteDetailWire['current']): QuoteLineDraft[] {
    return revision.lines.map((l) => ({
        key: newLineKey(),
        productId: l.productId,
        productName: l.productId ? l.lineLabel : null,
        listUnitPrice: l.listUnitPrice,
        lineLabel: l.lineLabel,
        unitLabel: l.unitLabel,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        discountPercent: l.discountBp > 0 ? l.discountPercent : '',
        taxRatePercent: l.taxRatePercent,
    }));
}

// ─── Commands ───────────────────────────────────────────────────────────────

/**
 * One command id per thing the person asks for: kept when the same request is
 * sent again, so a retry is answered with the first result. The server's
 * shape: 8 to 200 letters, digits or `._:-`.
 */
export function newQuoteCommandId(prefix: string): string {
    const c = globalThis.crypto;
    if (c && typeof c.randomUUID === 'function') return `${prefix}-${c.randomUUID()}`;
    const bytes = new Uint8Array(16);
    c.getRandomValues(bytes);
    return `${prefix}-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * A local day and time (`YYYY-MM-DD`, `HH:MM`) as the ISO instant the server
 * takes, or null when either is missing or malformed.
 */
export function instantOf(day: string, time: string): string | null {
    const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
    const t = /^(\d{2}):(\d{2})$/.exec(time);
    if (!d || !t) return null;
    const at = new Date(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2]), 0, 0);
    return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

/** Now, as the day and minute fields show it. */
export function nowFields(now: Date = new Date()): { day: string; time: string } {
    const pad = (n: number) => String(n).padStart(2, '0');
    return {
        day: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
        time: `${pad(now.getHours())}:${pad(now.getMinutes())}`,
    };
}
