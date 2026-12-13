/**
 * CRM's normalisers (Inflect Business P03): the pure rules that turn what a
 * person typed into the keys CRM searches and matches on. No I/O.
 *
 * - A NAME KEY is for search and similarity only: accents on Latin letters
 *   removed, lower case, inner whitespace collapsed. Cyrillic stays Cyrillic,
 *   with its own letters (Й is not И). It is never an identity.
 * - A COMPANY IDENTIFIER is upper case with every separator removed, and loses
 *   its country prefix when that prefix is the jurisdiction and a digit
 *   follows. Only a VERIFIED identifier is an identity.
 * - An e-mail address or a phone number is matched by its keyed lookup hash,
 *   never by value, and never as a unique person key: a shared mailbox or a
 *   switchboard is not a person.
 */

/** Search key for a name: Latin accents folded, lower case, single-spaced. Empty for nothing. */
export function nameKey(value: string | null | undefined): string {
    if (!value) return '';
    return value
        .normalize('NFKD')
        .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
        .normalize('NFC')
        .toLowerCase()
        .replace(/[\s ]+/g, ' ')
        .trim();
}

/** ISO 3166-1 alpha-2, upper case, or null when it is not two letters. */
export function jurisdictionCode(value: string | null | undefined): string | null {
    const code = (value ?? '').trim().toUpperCase();
    return /^[A-Z]{2}$/.test(code) ? code : null;
}

/**
 * A company identifier as stored and compared: upper case, letters and digits
 * only. One written with its own jurisdiction's prefix before a digit
 * (`BG123…` for BG, the VAT form people also type for a company number) loses
 * the prefix, so `BG 123 456 789` and `123456789` are one value. A prefix that
 * is part of the number itself (`SC123456` in GB) is kept. Null when nothing
 * is left.
 */
export function companyIdentifierValue(jurisdiction: string, raw: string | null | undefined): string | null {
    let value = (raw ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');
    if (value.startsWith(jurisdiction) && /^[0-9]$/.test(value.charAt(jurisdiction.length))) {
        value = value.slice(jurisdiction.length);
    }
    return value.length > 0 ? value : null;
}

/** An e-mail address as hashed: trimmed and lower-cased. Null when it is not an address. */
export function emailForLookup(value: string | null | undefined): string | null {
    const v = (value ?? '').trim().toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : null;
}

/**
 * A phone number as hashed: digits only, with a leading `+` kept. Null when
 * fewer than six digits remain (an extension, a typo).
 */
export function phoneForLookup(value: string | null | undefined): string | null {
    const raw = (value ?? '').trim();
    if (!raw) return null;
    const digits = raw.replace(/\D/g, '');
    if (digits.length < 6) return null;
    return (raw.startsWith('+') ? '+' : '') + digits;
}
