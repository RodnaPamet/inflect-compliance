/**
 * The personal identifiers and account numbers ERP's statutory records hold
 * (Inflect Business P22.1): shape and check digits only, never whose they
 * are. Pure. No message, error or log built from here carries a value.
 *
 * @module lib/erp/hr/identifiers
 */

export type PersonalIdentifierKind = 'EGN' | 'LNCH' | 'NAP_SERVICE_NUMBER';

const TEN_DIGITS = /^\d{10}$/;
const EGN_WEIGHTS = [2, 4, 8, 5, 10, 9, 7, 3, 6] as const;
const LNCH_WEIGHTS = [21, 19, 17, 13, 11, 9, 7, 3, 1] as const;

function weighted(digits: string, weights: readonly number[]): number {
    return weights.reduce((sum, w, i) => sum + w * Number(digits[i]), 0);
}

/** The birth day an ЕГН encodes, or null when it is no real day. */
export function egnBirthDay(egn: string): string | null {
    const yy = Number(egn.slice(0, 2));
    let mm = Number(egn.slice(2, 4));
    const dd = Number(egn.slice(4, 6));
    let century = 1900;
    if (mm > 40) {
        mm -= 40;
        century = 2000;
    } else if (mm > 20) {
        mm -= 20;
        century = 1800;
    }
    const d = new Date(Date.UTC(century + yy, mm - 1, dd));
    if (d.getUTCMonth() !== mm - 1 || d.getUTCDate() !== dd || mm < 1) return null;
    return d.toISOString().slice(0, 10);
}

/** A well-formed ЕГН: ten digits, a real birth day and the right check digit. */
export function isValidEgn(value: string): boolean {
    if (!TEN_DIGITS.test(value) || egnBirthDay(value) === null) return false;
    return (weighted(value, EGN_WEIGHTS) % 11) % 10 === Number(value[9]);
}

/** A well-formed ЛНЧ: ten digits and the right check digit. */
export function isValidLnch(value: string): boolean {
    return TEN_DIGITS.test(value) && weighted(value, LNCH_WEIGHTS) % 10 === Number(value[9]);
}

/**
 * Whether a value is acceptable for its kind. НАП publishes no check digit
 * for a service number, so only its ten digits are checked.
 */
export function isValidPersonalIdentifier(kind: PersonalIdentifierKind, value: string): boolean {
    if (kind === 'EGN') return isValidEgn(value);
    if (kind === 'LNCH') return isValidLnch(value);
    return TEN_DIGITS.test(value);
}

/** Digits only: what a person types with spaces is stored and hashed without. */
export function normalizePersonalIdentifier(value: string): string {
    return value.replace(/\s+/g, '');
}

/** An IBAN without spaces, in capitals. */
export function normalizeIban(value: string): string {
    return value.replace(/\s+/g, '').toUpperCase();
}

/** A well-formed IBAN: its shape and its mod-97 check. */
export function isValidIban(value: string): boolean {
    if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(value)) return false;
    if (value.startsWith('BG') && value.length !== 22) return false;
    let rest = 0;
    for (const ch of value.slice(4) + value.slice(0, 4)) {
        const n = ch >= 'A' ? ch.charCodeAt(0) - 55 : Number(ch);
        rest = (rest * (n > 9 ? 100 : 10) + n) % 97;
    }
    return rest === 1;
}

/** The last four characters behind dots: what an authorised reader sees first. */
export function maskTail(value: string): string {
    return `••••${value.slice(-4)}`;
}
