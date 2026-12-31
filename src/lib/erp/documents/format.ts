/**
 * How a printed ERP document writes numbers and days, in Bulgarian and
 * English: digit by digit from the stored figures, never through a float or
 * `Intl`, so a document prints the same on every server. Client-safe.
 */
export const DOCUMENT_LOCALES = ['bg', 'en'] as const;
export type DocumentLocale = (typeof DOCUMENT_LOCALES)[number];

const NBSP = '\u00A0';
const SEPARATORS: Readonly<Record<DocumentLocale, { group: string; decimal: string }>> = {
    bg: { group: NBSP, decimal: ',' },
    en: { group: ',', decimal: '.' },
};

/** Decimal text in the locale's separators, its fraction padded to `minFraction` and never shortened. */
export function printedDecimal(text: string, locale: DocumentLocale, minFraction = 0): string {
    const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text.trim());
    if (!m) return text;
    const { group, decimal } = SEPARATORS[locale];
    const whole = m[2].replace(/^0+(?=\d)/, '').replace(/\B(?=(\d{3})+(?!\d))/g, group);
    const fraction = (m[3] ?? '').padEnd(minFraction, '0');
    return `${m[1]}${whole}${fraction ? `${decimal}${fraction}` : ''}`;
}

/** Cents as an amount with its currency. */
export function printedAmount(minor: number, currency: string, locale: DocumentLocale): string {
    const digits = String(Math.abs(minor)).padStart(3, '0');
    return `${minor < 0 ? '-' : ''}${printedDecimal(`${digits.slice(0, -2)}.${digits.slice(-2)}`, locale)}${NBSP}${currency}`;
}

/** Basis points as a percentage. */
export function printedPercent(bp: number, locale: DocumentLocale): string {
    const rest = String(bp % 100).padStart(2, '0').replace(/0+$/, '');
    return `${printedDecimal(rest ? `${Math.floor(bp / 100)}.${rest}` : String(Math.floor(bp / 100)), locale)}%`;
}

/** `YYYY-MM-DD` as `DD.MM.YYYY`, with „г.“ in Bulgarian. */
export function printedDay(day: string, locale: DocumentLocale): string {
    const text = `${day.slice(8, 10)}.${day.slice(5, 7)}.${day.slice(0, 4)}`;
    return locale === 'bg' ? `${text}${NBSP}г.` : text;
}

/** An IBAN in groups of four, as a person reads it off paper. */
export function printedIban(iban: string): string {
    return iban.replace(/(.{4})(?=.)/g, `$1${NBSP}`);
}
