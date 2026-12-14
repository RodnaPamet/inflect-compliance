/**
 * How CRM's quote usecases read a value a caller typed (Inflect Business
 * P06.1): plain text bounded and sanitised, a percentage as basis points, a
 * price as decimal text. Every refusal names its field.
 */
import { badRequest } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { parsePercentToBp, parseQuoteDecimal } from '@/lib/crm/quote-pricing';

/** Plain text as stored: sanitised, trimmed, inner spaces collapsed, at most `max` characters. Null for nothing. */
export function quoteText(value: string | null | undefined, max: number, field: string): string | null {
    if (value === null || value === undefined) return null;
    const clean = sanitizePlainText(String(value)).trim().replace(/[ \t]+/g, ' ');
    if (!clean) return null;
    if (clean.length > max) {
        throw badRequest('The text is too long.', { reason: 'CRM_TEXT_TOO_LONG', field, max });
    }
    return clean;
}

/** As `quoteText`, but required. */
export function requiredQuoteText(value: string | null | undefined, max: number, field: string): string {
    const text = quoteText(value, max, field);
    if (text === null) throw badRequest('A value is required.', { reason: 'CRM_FIELD_REQUIRED', field });
    return text;
}

/** A percentage typed as decimal text (`"20"`, `"12.5"`) in basis points. */
export function percentField(value: string, field: string): number {
    const bp = parsePercentToBp(value);
    if (bp === null) {
        throw badRequest('A percentage is a number from 0 to 100 with at most two decimals.', {
            reason: 'CRM_PERCENT_INVALID',
            field,
        });
    }
    return bp;
}

/** A price typed as decimal text, kept as entered (leading zeros removed). */
export function priceField(value: string, field: string): string {
    const parsed = parseQuoteDecimal(value);
    if (!parsed) {
        throw badRequest('A price is a number of at most twelve digits and six decimals.', {
            reason: 'CRM_PRICE_INVALID',
            field,
        });
    }
    return parsed.text;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** `YYYY-MM-DD` as a UTC midnight, or a refusal. */
export function dayField(value: string, field: string): Date {
    const d = DATE_ONLY.test(value) ? new Date(`${value}T00:00:00.000Z`) : null;
    if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) {
        throw badRequest('That is not a date.', { reason: 'CRM_DATE_INVALID', field });
    }
    return d;
}

/** Today's UTC date at midnight. */
export function utcToday(now: Date = new Date()): Date {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/** A `@db.Date` value as `YYYY-MM-DD`. */
export function dayText(d: Date): string {
    return d.toISOString().slice(0, 10);
}
