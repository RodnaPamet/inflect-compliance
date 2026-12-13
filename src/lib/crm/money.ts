/**
 * CRM money (Inflect Business P04): a deal's value as an integer count of its
 * currency's minor units, read from and written as decimal text. No binary
 * floating point touches an amount: the text is split on its decimal point and
 * the digits are joined as integers, and a total is a sum of integers.
 *
 * Totals are kept per currency. No exchange rate is applied anywhere in CRM
 * until finance approves an exchange-rate policy (CRM.md).
 */

/** The most a deal can be worth, in minor units (the column is a 32-bit integer, CHECK-pinned). */
export const CRM_AMOUNT_MINOR_MAX = 2_000_000_000;

/** ISO 4217 codes whose minor unit is not a hundredth. Every other code has two decimals. */
const MINOR_UNIT_EXCEPTIONS: Readonly<Record<string, number>> = {
    BIF: 0, CLP: 0, DJF: 0, GNF: 0, ISK: 0, JPY: 0, KMF: 0, KRW: 0, PYG: 0,
    RWF: 0, UGX: 0, UYI: 0, VND: 0, VUV: 0, XAF: 0, XOF: 0, XPF: 0,
    BHD: 3, IQD: 3, JOD: 3, KWD: 3, LYD: 3, OMR: 3, TND: 3,
};

const CURRENCY = /^[A-Z]{3}$/;
const DECIMAL = /^(\d{1,13})(?:\.(\d{1,12}))?$/;

/** A three-letter ISO 4217 code, upper-cased, or null when it is not one. */
export function normaliseCurrency(value: string | null | undefined): string | null {
    const code = (value ?? '').trim().toUpperCase();
    return CURRENCY.test(code) ? code : null;
}

/** How many decimals a currency's minor unit has. */
export function minorUnitDigits(currency: string): number {
    return MINOR_UNIT_EXCEPTIONS[currency] ?? 2;
}

export type MoneyParseFailure = 'FORMAT' | 'PRECISION' | 'RANGE';

/**
 * Decimal text (`"1250"`, `"1250.5"`, `"1250.50"`) as minor units of
 * `currency`. A value with more decimals than the currency has is refused,
 * never rounded; so is a negative value, an exponent, a thousands separator,
 * and anything over `CRM_AMOUNT_MINOR_MAX`.
 */
export function parseAmountToMinor(
    text: string,
    currency: string,
): { ok: true; minor: number } | { ok: false; reason: MoneyParseFailure } {
    const m = DECIMAL.exec(text.trim());
    if (!m) return { ok: false, reason: 'FORMAT' };
    const digits = minorUnitDigits(currency);
    const fraction = m[2] ?? '';
    if (fraction.length > digits) return { ok: false, reason: 'PRECISION' };
    const joined = `${m[1]}${fraction.padEnd(digits, '0')}`.replace(/^0+(?=\d)/, '');
    // At most 16 digits: exact as a double only below 2^53, so compare as text first.
    if (joined.length > String(CRM_AMOUNT_MINOR_MAX).length) return { ok: false, reason: 'RANGE' };
    const minor = Number(joined);
    if (!Number.isSafeInteger(minor) || minor > CRM_AMOUNT_MINOR_MAX) return { ok: false, reason: 'RANGE' };
    return { ok: true, minor };
}

/**
 * Minor units as plain decimal text in major units (`125000` EUR →
 * `"1250.00"`). Works on a total of any size: the arithmetic is on the digits.
 */
export function formatMinorAsDecimal(minor: number | bigint, currency: string): string {
    const digits = minorUnitDigits(currency);
    const negative = minor < 0;
    const text = (negative ? -BigInt(minor) : BigInt(minor)).toString();
    if (digits === 0) return `${negative ? '-' : ''}${text}`;
    const padded = text.padStart(digits + 1, '0');
    return `${negative ? '-' : ''}${padded.slice(0, -digits)}.${padded.slice(-digits)}`;
}
