/**
 * The PM module's money (Islestone module A20b; Islestone's `src/lib/time/money.ts`, same
 * licensor; its ADR 0012 §6 and owner decision 273): one ISO 4217 currency per
 * workspace, every rate and amount a whole number of its minor units.
 *
 *   - A currency is three upper-case letters that `Intl.NumberFormat` knows
 *     (the database's CHECK holds the shape; this module holds the meaning).
 *   - A currency's minor-unit digits are `Intl.NumberFormat`'s (EUR 2, JPY 0,
 *     KWD 3), never a table of our own.
 *   - An amount is `round_half_up(minutes × hourly rate / 60)` in minor units,
 *     rounded per entry (`amountMinor`), so a total is the sum of its lines.
 *
 * Client-safe and pure.
 */

/** The highest hourly rate, in minor units (CHECK `BillableRate_rate_range`). */
export const RATE_MINOR_MAX = 2_000_000_000;

/** Whether `code` is a currency: three upper-case letters `Intl` formats as one. */
export function isCurrencyCode(code: string): boolean {
    if (!/^[A-Z]{3}$/.test(code)) return false;
    try {
        new Intl.NumberFormat('en', { style: 'currency', currency: code });
    } catch {
        return false;
    }
    // `Intl` accepts any well-formed code; the supported list says which are real.
    const supported = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf;
    return supported ? supported('currency').includes(code) : true;
}

/** The minor-unit digits of `currency` (2 for EUR, 0 for JPY, 3 for KWD). */
export function minorDigits(currency: string): number {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
}

/** `minor` minor units of `currency`, formatted (`€1,234.50`, `¥1,235`). */
export function formatMinorAmount(minor: number, currency: string, locale = 'en'): string {
    const digits = minorDigits(currency);
    return new Intl.NumberFormat(locale, { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(minor / 10 ** digits);
}

/** `minor` as a plain decimal in major units, for a spreadsheet cell or an input (`1234.50`). */
export function minorToDecimal(minor: number, currency: string): string {
    const digits = minorDigits(currency);
    const sign = minor < 0 ? '-' : '';
    const abs = Math.abs(minor);
    if (digits === 0) return `${sign}${abs}`;
    const scale = 10 ** digits;
    return `${sign}${Math.floor(abs / scale)}.${String(abs % scale).padStart(digits, '0')}`;
}

/**
 * What a person typed as an amount, in minor units; `null` for what is no
 * amount, holds more decimals than the currency has, or is over the cap. Both
 * ways of writing one are read, since a Bulgarian reader's decimal mark is the
 * comma: "1,234.50", "1.234,50", "1 234,50", "120,5". A lone comma before
 * three digits groups them ("1,234"), as Islestone reads it.
 */
export function parseMoney(text: string, currency: string): number | null {
    const digits = minorDigits(currency);
    const clean = text.replace(/\s/g, '');
    if (!/^\d[\d.,]*$/.test(clean)) return null;
    const comma = clean.lastIndexOf(',');
    const dot = clean.lastIndexOf('.');
    const loneComma = dot < 0 && comma >= 0 && clean.indexOf(',') === comma && clean.length - comma - 1 !== 3;
    const mark = dot >= 0 && dot > comma ? '.' : dot >= 0 || loneComma ? ',' : null;
    const at = mark === null ? -1 : clean.lastIndexOf(mark);
    const grouped = at < 0 ? clean : clean.slice(0, at);
    const fraction = at < 0 ? '' : clean.slice(at + 1);
    // Digits, or groups of three split by the mark that is not the decimal one.
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,3}(?:\.\d{3})+)$/.test(grouped) || (mark !== null && grouped.includes(mark))) return null;
    if (fraction.length > digits) return null;
    const whole = Number(grouped.replace(/[.,]/g, ''));
    const minor = whole * 10 ** digits + (fraction.length > 0 ? Number(fraction.padEnd(digits, '0')) : 0);
    if (!Number.isSafeInteger(minor) || minor > RATE_MINOR_MAX) return null;
    return minor;
}

/**
 * A billable entry's amount: `minutes × hourlyRateMinor / 60`, rounded half
 * up to a whole minor unit (decision 273: per entry, so a total is the sum of
 * its lines). Exact in a double: `minutes ≤ 1,440` and a rate ≤ 2×10⁹ keep the
 * product under 2⁵³.
 */
export function amountMinor(minutes: number, hourlyRateMinor: number): number {
    return Math.floor((minutes * hourlyRateMinor + 30) / 60);
}
