/**
 * The keys an external invoice reference is compared by (Inflect Business
 * P07.1). Finance types who issued an invoice outside Inflect and its number
 * there by hand, so the same invoice arrives spelled more than one way:
 * `Nula`, `nula` and `NULA`; `0000001234`, `1234` and `0000-001234`. A
 * reference is effective on one intent, judged by these keys, and a key that
 * matches another intent's sends the new reference to review rather than
 * letting one invoice settle two quotes.
 *
 * Folding is deliberately generous: two references that fold alike are put
 * to a person, never merged. So an issuer keeps only its letters and digits,
 * in lower case (Cyrillic included); a number drops spaces and the usual
 * separators, in upper case, and a number made only of digits drops its
 * leading zeros (a Bulgarian invoice number is ten digits, zero-padded).
 */

const SEPARATORS = /[\s\-/.#_]+/gu;

/** The issuer's comparison key, or null when nothing of it is a letter or digit. */
export function foldInvoiceIssuerKey(issuer: string): string | null {
    const key = issuer.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    return key.length > 0 ? key.slice(0, 120) : null;
}

/** The number's comparison key, or null when nothing is left of it. */
export function foldInvoiceReferenceKey(reference: string): string | null {
    let key = reference.normalize('NFKC').toUpperCase().replace(SEPARATORS, '');
    if (/^[0-9]+$/.test(key)) key = key.replace(/^0+(?=[0-9])/, '');
    return key.length > 0 ? key.slice(0, 100) : null;
}

/**
 * One line of printable text as typed: every run of whitespace or control
 * characters (a newline included) is one space, and the ends are trimmed. Null when nothing printable is left.
 */
export function singleLineText(value: string | null | undefined): string | null {
    if (value === null || value === undefined) return null;
    // eslint-disable-next-line no-control-regex
    const clean = String(value).normalize('NFKC').replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/gu, ' ').trim();
    return clean.length > 0 ? clean : null;
}
