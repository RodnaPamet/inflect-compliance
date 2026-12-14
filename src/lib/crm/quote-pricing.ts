/**
 * CRM quote pricing (Inflect Business P06.1): one revision's lines and totals,
 * computed from decimal text with integer arithmetic only.
 *
 * Every quantity and unit price arrives as decimal TEXT and is kept as given
 * (its source decimals). The arithmetic is on BigInt digits, never on a binary
 * float: a line's exact value is the fraction quantity × unit price × (1 −
 * discount), and each amount is rounded ONCE, to the currency's minor unit,
 * half away from zero (every amount here is non-negative, so half up).
 *
 * The rounding rule is named and pinned in every revision
 * (`QUOTE_ROUNDING_RULE`), so a later rule can sit beside this one without
 * moving a single stored total. Under `HALF_UP_PER_LINE/1`:
 *
 *   NET basis (prices exclude tax)
 *     line net   = round(quantity × unit price × (1 − discount))
 *     line tax   = round(line net × tax rate)
 *     line gross = line net + line tax
 *   GROSS basis (prices include tax)
 *     line gross = round(quantity × unit price × (1 − discount))
 *     line net   = round(line gross ÷ (1 + tax rate))
 *     line tax   = line gross − line net
 *
 * A line's EFFECTIVE discount is what an approval limit compares (P06.2): for
 * a line started from a catalogue product it is measured against the
 * product's list price, copied into the line as `listUnitPrice`, so lowering
 * the unit price counts exactly as a discount would; for a line with no list
 * price it is the stated discount. It is rounded up, so a fraction of a basis
 * point over a limit is over it.
 *
 * Totals are the sums of the rounded lines, and the tax breakdown sums the
 * lines of each rate: no total is rounded again, so the lines always add up to
 * what the document says. The rule is proposed, not yet reviewed by finance
 * (open item U05): a finance-approved example set is required before any
 * fiscal workflow is switched on, and no fiscal workflow exists in CRM.
 *
 * Pure and dependency-free (no Node built-in), so the quote editor can show
 * the same totals the server will store.
 */
import { CRM_AMOUNT_MINOR_MAX, minorUnitDigits } from './money';

/** The rule every revision priced by this module names. */
export const QUOTE_ROUNDING_RULE = 'HALF_UP_PER_LINE/1' as const;
export type QuoteRoundingRule = typeof QUOTE_ROUNDING_RULE;

/** The most lines one revision carries. */
export const QUOTE_LINES_MAX = 100;
/** The most decimals a quantity or a unit price keeps. */
export const QUOTE_DECIMALS_MAX = 6;
/** Basis points in one whole (100%). A discount or a tax rate is 0..10000. */
export const BASIS_POINTS = 10_000;

export type QuotePriceBasis = 'NET' | 'GROSS';

export interface QuoteLineInput {
    /** Decimal text, more than zero, at most `QUOTE_DECIMALS_MAX` decimals. */
    quantity: string;
    /** Decimal text in major units of the currency, zero or more. */
    unitPrice: string;
    /** 0..10000 basis points (1250 = 12.5%). */
    discountBp: number;
    /** 0..10000 basis points (2000 = 20%). */
    taxRateBp: number;
    /** The catalogue price the line started from, as decimal text; absent for a line of its own. */
    listUnitPrice?: string | null;
}

export interface PricedQuoteLine {
    /** The quantity as kept: trimmed, leading zeros removed, its decimals as given. */
    quantity: string;
    unitPrice: string;
    discountBp: number;
    taxRateBp: number;
    listUnitPrice: string | null;
    /** The discount against the list price (or the stated one, with none), 0..10000. */
    effectiveDiscountBp: number;
    netMinor: number;
    taxMinor: number;
    grossMinor: number;
}

export interface QuoteTaxBucket {
    taxRateBp: number;
    netMinor: number;
    taxMinor: number;
    grossMinor: number;
}

export interface PricedQuote {
    roundingRule: QuoteRoundingRule;
    lines: PricedQuoteLine[];
    netMinor: number;
    taxMinor: number;
    grossMinor: number;
    /** One bucket per tax rate, lowest rate first. */
    taxBreakdown: QuoteTaxBucket[];
    /** The largest effective line discount: what an approval limit is compared with. */
    maxDiscountBp: number;
    /** Lines with no catalogue list price. */
    customLineCount: number;
}

export type QuotePricingFailure =
    | 'NO_LINES'
    | 'TOO_MANY_LINES'
    | 'QUANTITY_FORMAT'
    | 'QUANTITY_ZERO'
    | 'PRICE_FORMAT'
    | 'LIST_PRICE_FORMAT'
    | 'DISCOUNT_RANGE'
    | 'TAX_RATE_RANGE'
    | 'LINE_TOO_LARGE'
    | 'TOTAL_TOO_LARGE';

export type QuotePricingResult =
    | { ok: true; quote: PricedQuote }
    | { ok: false; reason: QuotePricingFailure; line?: number };

// BigInt() rather than `0n` literals: the compile target predates ES2020.
const ZERO = BigInt(0);
const TWO = BigInt(2);
const TEN = BigInt(10);

/** At most 12 integer digits and `QUOTE_DECIMALS_MAX` decimals; no sign, exponent or separator. */
const DECIMAL = new RegExp(`^(\\d{1,12})(?:\\.(\\d{1,${QUOTE_DECIMALS_MAX}}))?$`);

interface ScaledDecimal {
    /** The value times 10^scale. */
    units: bigint;
    scale: number;
    /** The text as kept. */
    text: string;
}

/** Decimal text as an exact scaled integer, or null when it is not one. */
export function parseQuoteDecimal(raw: string): ScaledDecimal | null {
    const m = DECIMAL.exec(String(raw ?? '').trim());
    if (!m) return null;
    const whole = m[1].replace(/^0+(?=\d)/, '');
    const fraction = m[2] ?? '';
    return {
        units: BigInt(`${whole}${fraction}`),
        scale: fraction.length,
        text: fraction ? `${whole}.${fraction}` : whole,
    };
}

/**
 * A percentage as decimal text (`"20"`, `"12.5"`, `"7.25"`) in basis points,
 * or null when it is not 0..100 with at most two decimals.
 */
export function parsePercentToBp(raw: string): number | null {
    const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(String(raw ?? '').trim());
    if (!m) return null;
    const bp = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
    return bp <= BASIS_POINTS ? bp : null;
}

/** Basis points as percentage text: 2000 → `"20"`, 1250 → `"12.5"`, 725 → `"7.25"`. */
export function formatBpAsPercent(bp: number): string {
    const whole = Math.floor(bp / 100);
    const rest = bp % 100;
    if (rest === 0) return String(whole);
    return `${whole}.${String(rest).padStart(2, '0').replace(/0$/, '')}`;
}

/** num ÷ den rounded half up; both non-negative, den positive. */
function roundHalfUp(num: bigint, den: bigint): bigint {
    return (TWO * num + den) / (TWO * den);
}

function pow10(n: number): bigint {
    return TEN ** BigInt(n);
}

function isBasisPoints(value: number): boolean {
    return Number.isInteger(value) && value >= 0 && value <= BASIS_POINTS;
}

const MAX = BigInt(CRM_AMOUNT_MINOR_MAX);

/**
 * The discount a line gives against its list price, in basis points, rounded
 * up: 1 − unit price × (1 − discount) ÷ list price. A price above the list is
 * no discount; a zero list price, or none, leaves the stated discount.
 */
function effectiveDiscountOf(unitPrice: ScaledDecimal, discountBp: number, list: ScaledDecimal | null): number {
    if (!list || list.units === ZERO) return discountBp;
    // offered ÷ list in basis points = price × (10000 − d) × 10^ls ÷ (list × 10^ps).
    const num = unitPrice.units * BigInt(BASIS_POINTS - discountBp) * pow10(list.scale);
    const den = list.units * pow10(unitPrice.scale);
    const keptBp = num / den; // floored, so the discount is rounded up
    const effective = BigInt(BASIS_POINTS) - keptBp;
    if (effective <= ZERO) return 0;
    return Number(effective > BigInt(BASIS_POINTS) ? BigInt(BASIS_POINTS) : effective);
}

/**
 * Price one revision. Refuses (never rounds or clamps) a malformed quantity or
 * price, a zero quantity, a discount or rate outside 0..100%, and any line or
 * total beyond what an amount column holds.
 */
export function priceQuote(
    lines: readonly QuoteLineInput[],
    currency: string,
    basis: QuotePriceBasis,
): QuotePricingResult {
    if (lines.length === 0) return { ok: false, reason: 'NO_LINES' };
    if (lines.length > QUOTE_LINES_MAX) return { ok: false, reason: 'TOO_MANY_LINES' };
    const minor = pow10(minorUnitDigits(currency));
    const bp = BigInt(BASIS_POINTS);

    const priced: PricedQuoteLine[] = [];
    let net = ZERO;
    let tax = ZERO;
    let gross = ZERO;
    let maxDiscountBp = 0;
    let customLineCount = 0;
    const buckets = new Map<number, { net: bigint; tax: bigint; gross: bigint }>();

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const position = i + 1;
        const quantity = parseQuoteDecimal(line.quantity);
        if (!quantity) return { ok: false, reason: 'QUANTITY_FORMAT', line: position };
        if (quantity.units === ZERO) return { ok: false, reason: 'QUANTITY_ZERO', line: position };
        const unitPrice = parseQuoteDecimal(line.unitPrice);
        if (!unitPrice) return { ok: false, reason: 'PRICE_FORMAT', line: position };
        const hasList = line.listUnitPrice !== undefined && line.listUnitPrice !== null;
        const list = hasList ? parseQuoteDecimal(line.listUnitPrice as string) : null;
        if (hasList && !list) return { ok: false, reason: 'LIST_PRICE_FORMAT', line: position };
        if (!isBasisPoints(line.discountBp)) return { ok: false, reason: 'DISCOUNT_RANGE', line: position };
        if (!isBasisPoints(line.taxRateBp)) return { ok: false, reason: 'TAX_RATE_RANGE', line: position };

        // The line's exact value in minor units is extended ÷ denominator.
        const extended = quantity.units * unitPrice.units * (bp - BigInt(line.discountBp)) * minor;
        const denominator = pow10(quantity.scale + unitPrice.scale) * bp;
        const rate = BigInt(line.taxRateBp);
        let lineNet: bigint;
        let lineTax: bigint;
        let lineGross: bigint;
        if (basis === 'NET') {
            lineNet = roundHalfUp(extended, denominator);
            lineTax = roundHalfUp(lineNet * rate, bp);
            lineGross = lineNet + lineTax;
        } else {
            lineGross = roundHalfUp(extended, denominator);
            lineNet = roundHalfUp(lineGross * bp, bp + rate);
            lineTax = lineGross - lineNet;
        }
        if (lineGross > MAX) return { ok: false, reason: 'LINE_TOO_LARGE', line: position };

        net += lineNet;
        tax += lineTax;
        gross += lineGross;
        if (gross > MAX) return { ok: false, reason: 'TOTAL_TOO_LARGE' };
        const effectiveDiscountBp = effectiveDiscountOf(unitPrice, line.discountBp, list);
        maxDiscountBp = Math.max(maxDiscountBp, effectiveDiscountBp);
        if (!list) customLineCount += 1;
        const bucket = buckets.get(line.taxRateBp) ?? { net: ZERO, tax: ZERO, gross: ZERO };
        bucket.net += lineNet;
        bucket.tax += lineTax;
        bucket.gross += lineGross;
        buckets.set(line.taxRateBp, bucket);
        priced.push({
            quantity: quantity.text,
            unitPrice: unitPrice.text,
            discountBp: line.discountBp,
            taxRateBp: line.taxRateBp,
            listUnitPrice: list ? list.text : null,
            effectiveDiscountBp,
            netMinor: Number(lineNet),
            taxMinor: Number(lineTax),
            grossMinor: Number(lineGross),
        });
    }

    return {
        ok: true,
        quote: {
            roundingRule: QUOTE_ROUNDING_RULE,
            lines: priced,
            netMinor: Number(net),
            taxMinor: Number(tax),
            grossMinor: Number(gross),
            taxBreakdown: [...buckets.entries()]
                .sort(([a], [b]) => a - b)
                .map(([taxRateBp, b]) => ({
                    taxRateBp,
                    netMinor: Number(b.net),
                    taxMinor: Number(b.tax),
                    grossMinor: Number(b.gross),
                })),
            maxDiscountBp,
            customLineCount,
        },
    };
}
