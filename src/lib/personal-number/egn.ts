/**
 * A Bulgarian personal number (ЕГН), by shape and check digit only, never
 * whose it is. Pure and client-safe. No message, error or log built from here
 * carries a value.
 */

const TEN_DIGITS = /^\d{10}$/;
const EGN_WEIGHTS = [2, 4, 8, 5, 10, 9, 7, 3, 6] as const;

/** The birth day the first six digits say (a later century is written in the month), or null when it is no real day. */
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
    return mm >= 1 && d.getUTCMonth() === mm - 1 && d.getUTCDate() === dd ? d.toISOString().slice(0, 10) : null;
}

/** A well-formed ЕГН: ten digits, a real birth day and the right check digit. */
export function isValidEgn(value: string): boolean {
    if (!TEN_DIGITS.test(value) || egnBirthDay(value) === null) return false;
    const sum = EGN_WEIGHTS.reduce((total, weight, i) => total + weight * Number(value[i]), 0);
    return (sum % 11) % 10 === Number(value[9]);
}

/** Whether a text holds a well-formed ЕГН standing on its own, with or without one space, dot, dash or underscore after the birth day. */
export function textHoldsEgn(text: string): boolean {
    const runs = text.match(/(?<!\d)\d{6}[\s._-]?\d{4}(?!\d)/g) ?? [];
    return runs.some((run) => isValidEgn(run.replace(/\D/g, '')));
}
