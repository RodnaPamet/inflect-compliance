/**
 * How CRM's quotes are read (Inflect Business P06.1): the stored rows of a
 * revision as a view, with its money as decimal text, its status as it stands
 * today (an offer past its last valid day reads EXPIRED before anybody acts
 * on it), and its integrity re-checked on every read.
 *
 * The integrity check re-prices the stored lines under the revision's own
 * rounding rule and recomputes the content digest from the stored columns. A
 * revision whose lines, totals or digest disagree reads `MISMATCH`, and
 * P06.2 refuses every decision on it: the database freezes a revision, but a
 * reader never takes that on trust.
 */
import type { CrmQuotePriceBasis, CrmQuoteRevisionStatus, Prisma } from '@prisma/client';
import { formatMinorAsDecimal } from '@/lib/crm/money';
import { formatBpAsPercent, priceQuote, QUOTE_ROUNDING_RULE } from '@/lib/crm/quote-pricing';
import {
    revisionContentHash,
    type QuoteBuyerSnapshot,
    type QuoteContentInput,
    type QuoteSellerSnapshot,
} from '@/lib/crm/quote-content';
import { sellerOf } from './quote-settings';
import { dayText, utcToday } from './quote-values';

/** A revision still in play: at most one per quote (partial unique index). */
export const LIVE_REVISION_STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'PRESENTED'] as const satisfies readonly CrmQuoteRevisionStatus[];

export function isLiveRevisionStatus(status: CrmQuoteRevisionStatus): boolean {
    return (LIVE_REVISION_STATUSES as readonly string[]).includes(status);
}

/**
 * The status as it stands on `today`: a live revision whose last valid day
 * has passed is EXPIRED, whatever is stored, until a step stamps it so.
 */
export function effectiveRevisionStatus(
    status: CrmQuoteRevisionStatus,
    validUntil: Date,
    today: Date = utcToday(),
): CrmQuoteRevisionStatus {
    return isLiveRevisionStatus(status) && validUntil.getTime() < today.getTime() ? 'EXPIRED' : status;
}

/** `Q-0001`: the quote number as printed. */
export function quoteReference(quoteNumber: number): string {
    return `Q-${String(quoteNumber).padStart(4, '0')}`;
}

export const quoteLineSelect = {
    position: true,
    productId: true,
    lineLabel: true,
    unitLabel: true,
    quantity: true,
    unitPrice: true,
    listUnitPrice: true,
    discountBp: true,
    taxRateBp: true,
    netMinor: true,
    taxMinor: true,
    grossMinor: true,
} as const;

export const quoteRevisionSelect = {
    id: true,
    quoteId: true,
    revisionNumber: true,
    status: true,
    statusChangedAt: true,
    currency: true,
    priceBasis: true,
    roundingRule: true,
    templateVersion: true,
    validUntil: true,
    buyerJson: true,
    sellerJson: true,
    lineCount: true,
    netMinor: true,
    taxMinor: true,
    grossMinor: true,
    taxBreakdownJson: true,
    maxDiscountBp: true,
    contentHash: true,
    createdByUserId: true,
    createdAt: true,
    lines: { select: quoteLineSelect, orderBy: { position: 'asc' as const } },
} as const;

export type QuoteRevisionRow = Prisma.CrmQuoteRevisionGetPayload<{ select: typeof quoteRevisionSelect }>;
type QuoteLineRow = QuoteRevisionRow['lines'][number];

export interface CrmQuoteLineView {
    position: number;
    productId: string | null;
    lineLabel: string;
    unitLabel: string;
    quantity: string;
    unitPrice: string;
    listUnitPrice: string | null;
    discountBp: number;
    discountPercent: string;
    taxRateBp: number;
    taxRatePercent: string;
    netMinor: number;
    taxMinor: number;
    grossMinor: number;
    net: string;
    tax: string;
    gross: string;
}

export interface CrmQuoteTaxBucketView {
    taxRateBp: number;
    taxRatePercent: string;
    netMinor: number;
    taxMinor: number;
    grossMinor: number;
    net: string;
    tax: string;
    gross: string;
}

/**
 * VERIFIED: the stored lines re-price to the stored totals and the stored
 * columns digest to the stored hash. MISMATCH: one of them does not.
 * RULE_UNKNOWN: the revision names a rounding rule this build cannot apply.
 */
export type QuoteIntegrity = 'VERIFIED' | 'MISMATCH' | 'RULE_UNKNOWN';

export interface CrmQuoteRevisionView {
    id: string;
    quoteId: string;
    revisionNumber: number;
    /** As stored. */
    status: CrmQuoteRevisionStatus;
    /** As it stands today (see `effectiveRevisionStatus`). */
    effectiveStatus: CrmQuoteRevisionStatus;
    statusChangedAt: Date;
    currency: string;
    priceBasis: CrmQuotePriceBasis;
    roundingRule: string;
    templateVersion: string;
    /** `YYYY-MM-DD`, the last day the offer stands. */
    validUntil: string;
    buyer: QuoteBuyerSnapshot;
    seller: QuoteSellerSnapshot;
    lines: CrmQuoteLineView[];
    netMinor: number;
    taxMinor: number;
    grossMinor: number;
    net: string;
    tax: string;
    gross: string;
    taxBreakdown: CrmQuoteTaxBucketView[];
    maxDiscountBp: number;
    maxDiscountPercent: string;
    /** Lines written without a catalogue product. */
    customLineCount: number;
    contentHash: string;
    integrity: QuoteIntegrity;
    createdByUserId: string | null;
    createdAt: Date;
}

/** The stored buyer, read defensively. */
export function buyerOf(json: Prisma.JsonValue): QuoteBuyerSnapshot {
    const o = (json && typeof json === 'object' && !Array.isArray(json) ? json : {}) as Record<string, unknown>;
    const s = (k: string): string | null => (typeof o[k] === 'string' ? (o[k] as string) : null);
    const ids = Array.isArray(o.identifiers) ? o.identifiers : [];
    return {
        accountId: s('accountId') ?? '',
        name: s('name') ?? '',
        identifiers: ids
            .filter((i): i is Record<string, unknown> => !!i && typeof i === 'object' && !Array.isArray(i))
            .map((i) => ({
                kind: typeof i.kind === 'string' ? i.kind : '',
                jurisdiction: typeof i.jurisdiction === 'string' ? i.jurisdiction : '',
                value: typeof i.value === 'string' ? i.value : '',
                verified: i.verified === true,
            })),
        contactPersonId: s('contactPersonId'),
        contactName: s('contactName'),
        billingAddress: s('billingAddress'),
    };
}

function breakdownOf(json: Prisma.JsonValue): Array<{ taxRateBp: number; netMinor: number; taxMinor: number; grossMinor: number }> {
    if (!Array.isArray(json)) return [];
    return json
        .filter((b): b is Record<string, Prisma.JsonValue> => !!b && typeof b === 'object' && !Array.isArray(b))
        .map((b) => ({
            taxRateBp: Number(b.taxRateBp),
            netMinor: Number(b.netMinor),
            taxMinor: Number(b.taxMinor),
            grossMinor: Number(b.grossMinor),
        }));
}

/** The digest input of a stored revision, from its own columns only. */
export function contentInputOf(tenantId: string, quoteNumber: number, row: QuoteRevisionRow): QuoteContentInput {
    return {
        tenantId,
        quoteId: row.quoteId,
        quoteNumber,
        revisionNumber: row.revisionNumber,
        currency: row.currency,
        priceBasis: row.priceBasis,
        roundingRule: row.roundingRule,
        templateVersion: row.templateVersion,
        validUntil: dayText(row.validUntil),
        buyer: buyerOf(row.buyerJson),
        seller: sellerOf(row.sellerJson),
        lines: row.lines.map((l) => ({ ...l })),
        netMinor: row.netMinor,
        taxMinor: row.taxMinor,
        grossMinor: row.grossMinor,
        maxDiscountBp: row.maxDiscountBp,
        taxBreakdown: breakdownOf(row.taxBreakdownJson),
    };
}

/** Re-price the stored lines and recompute the digest; see `QuoteIntegrity`. */
export function integrityOf(tenantId: string, quoteNumber: number, row: QuoteRevisionRow): QuoteIntegrity {
    if (row.roundingRule !== QUOTE_ROUNDING_RULE) return 'RULE_UNKNOWN';
    if (row.lines.length !== row.lineCount) return 'MISMATCH';
    const repriced = priceQuote(
        row.lines.map((l) => ({
            quantity: l.quantity,
            unitPrice: l.unitPrice,
            discountBp: l.discountBp,
            taxRateBp: l.taxRateBp,
            listUnitPrice: l.listUnitPrice,
        })),
        row.currency,
        row.priceBasis,
    );
    if (!repriced.ok) return 'MISMATCH';
    const q = repriced.quote;
    const linesAgree = q.lines.every((p, i) => {
        const l: QuoteLineRow = row.lines[i];
        return l.position === i + 1 && p.netMinor === l.netMinor && p.taxMinor === l.taxMinor && p.grossMinor === l.grossMinor;
    });
    const stored = breakdownOf(row.taxBreakdownJson);
    const breakdownAgrees = stored.length === q.taxBreakdown.length
        && q.taxBreakdown.every((b, i) => stored[i].taxRateBp === b.taxRateBp
            && stored[i].netMinor === b.netMinor && stored[i].taxMinor === b.taxMinor && stored[i].grossMinor === b.grossMinor);
    if (!linesAgree || !breakdownAgrees
        || q.netMinor !== row.netMinor || q.taxMinor !== row.taxMinor || q.grossMinor !== row.grossMinor
        || q.maxDiscountBp !== row.maxDiscountBp) {
        return 'MISMATCH';
    }
    return revisionContentHash(contentInputOf(tenantId, quoteNumber, row)) === row.contentHash ? 'VERIFIED' : 'MISMATCH';
}

function money(minor: number, currency: string): string {
    return formatMinorAsDecimal(minor, currency);
}

export function toRevisionView(tenantId: string, quoteNumber: number, row: QuoteRevisionRow, today: Date = utcToday()): CrmQuoteRevisionView {
    const c = row.currency;
    return {
        id: row.id,
        quoteId: row.quoteId,
        revisionNumber: row.revisionNumber,
        status: row.status,
        effectiveStatus: effectiveRevisionStatus(row.status, row.validUntil, today),
        statusChangedAt: row.statusChangedAt,
        currency: c,
        priceBasis: row.priceBasis,
        roundingRule: row.roundingRule,
        templateVersion: row.templateVersion,
        validUntil: dayText(row.validUntil),
        buyer: buyerOf(row.buyerJson),
        seller: sellerOf(row.sellerJson),
        lines: row.lines.map((l) => ({
            ...l,
            discountPercent: formatBpAsPercent(l.discountBp),
            taxRatePercent: formatBpAsPercent(l.taxRateBp),
            net: money(l.netMinor, c),
            tax: money(l.taxMinor, c),
            gross: money(l.grossMinor, c),
        })),
        netMinor: row.netMinor,
        taxMinor: row.taxMinor,
        grossMinor: row.grossMinor,
        net: money(row.netMinor, c),
        tax: money(row.taxMinor, c),
        gross: money(row.grossMinor, c),
        taxBreakdown: breakdownOf(row.taxBreakdownJson).map((b) => ({
            ...b,
            taxRatePercent: formatBpAsPercent(b.taxRateBp),
            net: money(b.netMinor, c),
            tax: money(b.taxMinor, c),
            gross: money(b.grossMinor, c),
        })),
        maxDiscountBp: row.maxDiscountBp,
        maxDiscountPercent: formatBpAsPercent(row.maxDiscountBp),
        customLineCount: row.lines.filter((l) => l.productId === null).length,
        contentHash: row.contentHash,
        integrity: integrityOf(tenantId, quoteNumber, row),
        createdByUserId: row.createdByUserId,
        createdAt: row.createdAt,
    };
}
