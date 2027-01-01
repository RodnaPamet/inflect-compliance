/**
 * What a document's lines come to: VAT per line, totals per rate, and a
 * line's net amount from its quantity, unit price and discount. Pure and
 * client-safe, so a form shows the figures the server will store.
 */

/** VAT rates a line may carry, in basis points (20 %, 9 %, 0 %). */
export const ERP_VAT_RATES_BP = [2000, 900, 0] as const;

/**
 * Why a line carries no VAT, a closed list. The two service grounds say where
 * the service is supplied (ЗДДС чл. 21 ал. 2); an exempt supply names its
 * article; `NOT_REGISTERED` is a seller without a VAT registration (чл. 113
 * ал. 9).
 */
export const ERP_EXEMPT_ARTICLES = ['39', '40', '41', '42', '43', '44', '45', '46', '47', '48', '49', '50'] as const;
export const ERP_VAT_GROUNDS = [
    'SERVICE_TO_EU', 'SERVICE_OUTSIDE_EU', 'NOT_REGISTERED',
    'EXEMPT_39', 'EXEMPT_40', 'EXEMPT_41', 'EXEMPT_42', 'EXEMPT_43', 'EXEMPT_44',
    'EXEMPT_45', 'EXEMPT_46', 'EXEMPT_47', 'EXEMPT_48', 'EXEMPT_49', 'EXEMPT_50',
] as const;
export type ErpVatGround = (typeof ERP_VAT_GROUNDS)[number];

/** One line of a sale: a net amount in minor units and its VAT rate. */
export interface SaleLine {
    readonly label: string;
    readonly netMinor: number;
    readonly vatRateBp: number;
    /** What the VAT Act also asks of a line (чл. 114 ал. 1 т. 9, 11 and 12). All or none. */
    readonly quantity?: string;
    readonly unit?: string;
    readonly unitPrice?: string;
    readonly discountBp?: number;
    /** Required on a line with no VAT once the line states its quantity. */
    readonly ground?: ErpVatGround;
}

export interface PricedSale {
    readonly netMinor: number;
    readonly vatMinor: number;
    readonly grossMinor: number;
    readonly byRate: ReadonlyArray<{ vatRateBp: number; netMinor: number; vatMinor: number }>;
}

/** VAT on one net amount, rounded half away from zero to the minor unit. */
export function vatOf(netMinor: number, vatRateBp: number): number {
    const raw = Math.abs(netMinor) * vatRateBp;
    const q = Math.floor(raw / 10000);
    const rounded = raw - q * 10000 >= 5000 ? q + 1 : q;
    return netMinor < 0 ? -rounded : rounded;
}

/** Price a sale per line; totals are the sums of the rounded lines. */
export function priceSale(lines: readonly SaleLine[]): PricedSale {
    const rates = new Map<number, { netMinor: number; vatMinor: number }>();
    let netMinor = 0;
    let vatMinor = 0;
    for (const l of lines) {
        const v = vatOf(l.netMinor, l.vatRateBp);
        netMinor += l.netMinor;
        vatMinor += v;
        const r = rates.get(l.vatRateBp) ?? { netMinor: 0, vatMinor: 0 };
        rates.set(l.vatRateBp, { netMinor: r.netMinor + l.netMinor, vatMinor: r.vatMinor + v });
    }
    const byRate = [...rates.entries()].sort((a, b) => b[0] - a[0]).map(([vatRateBp, r]) => ({ vatRateBp, ...r }));
    return { netMinor, vatMinor, grossMinor: netMinor + vatMinor, byRate };
}

const QUANTITY = /^(0|[1-9]\d{0,8})(?:\.(\d{1,6}))?$/;
const UNIT_PRICE = /^(-?)(0|[1-9]\d{0,8})(?:\.(\d{1,6}))?$/;
const ZERO = BigInt(0);

/** A quantity in millionths, above zero, or null. */
export function quantityMicro(text: string): bigint | null {
    const m = QUANTITY.exec(text);
    if (!m) return null;
    const micro = BigInt(m[1]) * BigInt(1_000_000) + BigInt((m[2] ?? '').padEnd(6, '0'));
    return micro > ZERO ? micro : null;
}

/** A unit price in millionths of the currency's unit, or null. Negative takes something back off the document. */
export function unitPriceMicro(text: string): bigint | null {
    const m = UNIT_PRICE.exec(text);
    if (!m) return null;
    const micro = BigInt(m[2]) * BigInt(1_000_000) + BigInt((m[3] ?? '').padEnd(6, '0'));
    return m[1] === '-' ? -micro : micro;
}

/**
 * Quantity times unit price less the discount, in minor units, rounded once,
 * half away from zero. Null when a figure is not one, or the result is past
 * what a line may carry.
 */
export function lineNetMinor(quantity: string, unitPrice: string, discountBp = 0): number | null {
    const q = quantityMicro(quantity);
    const p = unitPriceMicro(unitPrice);
    if (q === null || p === null || !Number.isInteger(discountBp) || discountBp < 0 || discountBp > 10_000) return null;
    // millionths * millionths * basis points, over the same scales, in cents.
    const scaled = q * (p < ZERO ? -p : p) * BigInt(10_000 - discountBp) * BigInt(100);
    const scale = BigInt(10) ** BigInt(16);
    const whole = scaled / scale + (scaled % scale) * BigInt(2) / scale;
    if (whole > BigInt(1_000_000_000)) return null;
    return p < ZERO ? -Number(whole) : Number(whole);
}

/** Whether every line states its quantity, unit and unit price. */
export function isDetailed(lines: readonly SaleLine[]): boolean {
    return lines.length > 0 && lines.every((l) => l.quantity !== undefined && l.unit !== undefined && l.unitPrice !== undefined);
}

export type LineDetailProblem = 'QUANTITY' | 'UNIT' | 'UNIT_PRICE' | 'DISCOUNT' | 'NET_DIFFERS' | 'GROUND_MISSING' | 'GROUND_NOT_EXPECTED';

/** The first thing wrong with a detailed line, or null. */
export function lineDetailProblem(l: SaleLine): LineDetailProblem | null {
    if (l.quantity === undefined || quantityMicro(l.quantity) === null) return 'QUANTITY';
    if (l.unit === undefined || l.unit.trim().length < 1 || l.unit.length > 20) return 'UNIT';
    if (l.unitPrice === undefined || unitPriceMicro(l.unitPrice) === null) return 'UNIT_PRICE';
    if (l.discountBp !== undefined && (!Number.isInteger(l.discountBp) || l.discountBp < 0 || l.discountBp > 10_000)) return 'DISCOUNT';
    if (lineNetMinor(l.quantity, l.unitPrice, l.discountBp ?? 0) !== l.netMinor) return 'NET_DIFFERS';
    if (l.vatRateBp === 0 && l.ground === undefined) return 'GROUND_MISSING';
    if (l.vatRateBp !== 0 && l.ground !== undefined) return 'GROUND_NOT_EXPECTED';
    return null;
}

/** The member states, as ISO codes. Northern Ireland counts for goods only, so it is not here. */
export const EU_COUNTRIES: ReadonlySet<string> = new Set([
    'AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'HU',
    'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK',
]);

export type GroundBuyerProblem =
    /** The ground is for a buyer elsewhere. */
    | 'GROUND_FOR_ANOTHER_COUNTRY'
    /** A sale to a private person abroad, which the product does not cover yet. */
    | 'BUYER_NOT_A_BUSINESS'
    /** A business in the EU is named by its VAT number of that state. */
    | 'EU_VAT_NUMBER_MISSING'
    /** Goods, or anything else that is not a service supplied where the buyer is: not covered yet. */
    | 'GOODS_ABROAD';

/** Whether the lines' grounds fit who and where the buyer is. `euVatNumber` says the buyer holds one of its own state. */
export function groundBuyerProblem(
    lines: readonly SaleLine[],
    buyer: { readonly countryCode: string; readonly isBusiness: boolean; readonly euVatNumber: boolean },
): GroundBuyerProblem | null {
    const place = buyer.countryCode === 'BG' ? null : EU_COUNTRIES.has(buyer.countryCode) ? 'SERVICE_TO_EU' : 'SERVICE_OUTSIDE_EU';
    for (const l of lines) {
        const crossesBorder = l.ground === 'SERVICE_TO_EU' || l.ground === 'SERVICE_OUTSIDE_EU';
        if (crossesBorder && l.ground !== place) return 'GROUND_FOR_ANOTHER_COUNTRY';
    }
    if (place === null || lines.every((l) => l.ground === 'NOT_REGISTERED')) return null;
    if (!buyer.isBusiness) return 'BUYER_NOT_A_BUSINESS';
    if (lines.some((l) => l.ground !== place && l.ground !== 'NOT_REGISTERED')) return 'GOODS_ABROAD';
    return place === 'SERVICE_TO_EU' && !buyer.euVatNumber ? 'EU_VAT_NUMBER_MISSING' : null;
}

/** The first day from which an invoice may be issued up to ten days after its tax point (ДВ 110/2026 § 32, § 106). */
export const TEN_DAY_INVOICES_FROM = '2028-07-01';

/** How many days after the tax point a document may still be issued: ЗДДС чл. 113 ал. 4 for an invoice, чл. 115 ал. 2 for a note. */
export function issueDaysAllowed(taxPointDay: string, kind: 'INVOICE' | 'DEBIT_NOTE' | 'CREDIT_NOTE' = 'INVOICE'): number {
    return kind === 'INVOICE' && taxPointDay >= TEN_DAY_INVOICES_FROM ? 10 : 5;
}

/** The first day on which a document names the seller's bank accounts (ЗДДС чл. 114 ал. 1 т. 16, ДВ 110/2026). */
export const IBAN_REQUIRED_FROM = '2028-07-01';

/** Whether a document issued on that day names the account to pay into. */
export const ibanRequired = (issueDay: string): boolean => issueDay >= IBAN_REQUIRED_FROM;

/** A protocol is issued within fifteen days of the tax becoming due (ЗДДС чл. 117 ал. 3). */
export const PROTOCOL_DAYS_ALLOWED = 15;

const EUR_RATE = /^(0|[1-9]\d{0,8})(?:\.(\d{1,6}))?$/;

/** How many units of a currency one euro is, in millionths, or null. Written as the European Central Bank publishes it. */
export function eurRateMicro(text: string): bigint | null {
    const m = EUR_RATE.exec(text);
    if (!m) return null;
    const micro = BigInt(m[1]) * BigInt(1_000_000) + BigInt((m[2] ?? '').padEnd(6, '0'));
    return micro > ZERO ? micro : null;
}

/** An amount of another currency in euro cents: divided by the rate, rounded half away from zero. */
export function inEuroMinor(minor: number, eurRate: string): number {
    const rate = eurRateMicro(eurRate);
    if (rate === null) throw new RangeError('not a euro rate');
    const scaled = BigInt(Math.abs(minor)) * BigInt(1_000_000);
    const whole = scaled / rate + (scaled % rate) * BigInt(2) / rate;
    return minor < 0 ? -Number(whole) : Number(whole);
}

/** What one unit of the currency is in euro, with nine decimals, as a journal line takes its rate. */
export function euroPerUnit(eurRate: string): string {
    const rate = eurRateMicro(eurRate);
    if (rate === null) throw new RangeError('not a euro rate');
    const scaled = BigInt(10) ** BigInt(15);
    const nano = scaled / rate + (scaled % rate) * BigInt(2) / rate;
    const text = nano.toString().padStart(10, '0');
    return `${text.slice(0, -9)}.${text.slice(-9)}`.replace(/\.?0+$/, '');
}

/** What one euro is in the document's currency, the day it is of, and where it was taken from. All three or none. */
export interface SaleRate {
    readonly eurRate: string;
    readonly eurRateDay: string;
    readonly eurRateSource: 'ECB' | 'TYPED';
}

/**
 * A sale of another currency in euro: each line's net converted, its VAT taken
 * from that, and the totals the sums. The print, the tax registers and the
 * ledger's VAT line all read this, so the three never differ by a cent.
 */
export function saleInEuro(lines: readonly Pick<SaleLine, 'netMinor' | 'vatRateBp'>[], eurRate: string): PricedSale {
    return priceSale(lines.map((l) => ({ label: '', netMinor: inEuroMinor(l.netMinor, eurRate), vatRateBp: l.vatRateBp })));
}

/** The lev and the euro are never converted: a document of theirs states no rate. */
export const needsEurRate = (currency: string): boolean => currency !== 'EUR' && currency !== 'BGN';

export interface StoredBillLine {
    readonly vatRateBp: number;
    readonly netMinor: number;
}

/** A bill's stored lines: none while it has none, and a line without whole figures is refused. */
export function storedBillLines(stored: unknown): StoredBillLine[] {
    if (stored === null || stored === undefined) return [];
    if (!Array.isArray(stored)) throw new Error('The stored lines of a bill are not a list.');
    return stored.map((line: Partial<StoredBillLine> | null) => {
        const vatRateBp = line?.vatRateBp;
        const netMinor = line?.netMinor;
        if (!Number.isSafeInteger(vatRateBp) || !Number.isSafeInteger(netMinor)) throw new Error('A stored line of a bill has no whole figures.');
        return { vatRateBp: Number(vatRateBp), netMinor: Number(netMinor) };
    });
}
