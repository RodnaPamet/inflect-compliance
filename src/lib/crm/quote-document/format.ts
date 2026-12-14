/**
 * How a quote document writes numbers and dates (Inflect Business P06.3a).
 *
 * Every figure comes from the revision as stored (minor units, decimal text,
 * basis points, `YYYY-MM-DD`) and is written here digit by digit, never
 * through a float or `Intl`: a stored offer must render the same bytes on
 * every server, whatever its ICU data, so that its file's hash stays true.
 *
 * English groups thousands with a comma and marks decimals with a point
 * (`4,800.00 EUR`); Bulgarian groups with a no-break space and marks decimals
 * with a comma (`4 800,00 EUR`). The currency code follows the amount in both.
 */
import { minorUnitDigits } from '@/lib/crm/money';

export type QuoteDocumentLocale = 'en' | 'bg';

export const QUOTE_DOCUMENT_LOCALES = ['en', 'bg'] as const satisfies readonly QuoteDocumentLocale[];

/** The no-break space Bulgarian groups thousands with. */
export const NBSP = '\u00A0';

const SEPARATORS: Record<QuoteDocumentLocale, { group: string; decimal: string }> = {
    en: { group: ',', decimal: '.' },
    bg: { group: NBSP, decimal: ',' },
};

const MONTHS_EN = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
];

function groupDigits(digits: string, group: string): string {
    let out = '';
    for (let i = 0; i < digits.length; i++) {
        if (i > 0 && (digits.length - i) % 3 === 0) out += group;
        out += digits[i];
    }
    return out;
}

/**
 * Decimal text (`"2400"`, `"0.125"`, `"-12.50"`) in the locale's separators,
 * its fraction padded to at least `minFraction` digits and never shortened.
 */
export function formatDecimalText(text: string, locale: QuoteDocumentLocale, minFraction = 0): string {
    const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text.trim());
    if (!m) return text;
    const { group, decimal } = SEPARATORS[locale];
    const whole = groupDigits(m[2].replace(/^0+(?=\d)/, ''), group);
    const fraction = (m[3] ?? '').padEnd(minFraction, '0');
    return `${m[1]}${whole}${fraction ? `${decimal}${fraction}` : ''}`;
}

/** Minor units as an amount with its currency code: `480000, 'EUR'` → `4,800.00 EUR`. */
export function formatDocumentAmount(minor: number, currency: string, locale: QuoteDocumentLocale): string {
    const digits = minorUnitDigits(currency);
    const negative = minor < 0;
    const text = String(Math.abs(Math.trunc(minor)));
    const padded = text.padStart(digits + 1, '0');
    const decimalText = digits === 0 ? padded : `${padded.slice(0, -digits)}.${padded.slice(-digits)}`;
    return `${negative ? '-' : ''}${formatDecimalText(decimalText, locale)} ${currency}`;
}

/** A unit price as stored, with at least the currency's minor digits: `"2400"` → `2,400.00`. */
export function formatUnitPrice(text: string, currency: string, locale: QuoteDocumentLocale): string {
    return formatDecimalText(text, locale, minorUnitDigits(currency));
}

/** A quantity as stored: `"1.5"` → `1.5` / `1,5`. */
export function formatQuantity(text: string, locale: QuoteDocumentLocale): string {
    return formatDecimalText(text, locale);
}

/** Basis points as a percentage: `2000` → `20%`, `1250` → `12.5%` / `12,5%`. */
export function formatPercent(bp: number, locale: QuoteDocumentLocale): string {
    const whole = Math.floor(bp / 100);
    const rest = bp % 100;
    const fraction = rest === 0 ? '' : String(rest).padStart(2, '0').replace(/0$/, '');
    return `${formatDecimalText(fraction ? `${whole}.${fraction}` : String(whole), locale)}%`;
}

/** A calendar day (`YYYY-MM-DD`): `14 December 2026` / `14.12.2026 г.`. */
export function formatDay(day: string, locale: QuoteDocumentLocale): string {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
    if (!m) return day;
    if (locale === 'bg') return `${m[3]}.${m[2]}.${m[1]} г.`;
    return `${Number(m[3])} ${MONTHS_EN[Number(m[2]) - 1]} ${m[1]}`;
}

/** The UTC calendar day of an instant, as `YYYY-MM-DD`. */
export function utcDayOf(instant: Date): string {
    return instant.toISOString().slice(0, 10);
}
