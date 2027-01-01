/**
 * The work-accident contribution by main activity for 2027 (P29). Pure.
 *
 * Annex 2 of the State Social Security Budget Act 2027 gives one rate to each
 * two-digit division of the activity classification КИД-2025, which replaced
 * КИД-2008. An employer under an old code is asked for the new one: a division
 * may have been split, renamed or moved.
 *
 * Read on 1 January 2027 in a published table of the annex; the divisions at
 * 1.1% and 0.9% were also read in the State Gazette's own text, whose page
 * stops after them. Not reviewed by an accountant.
 *
 * @module lib/erp/payroll/accident-rates
 */
const DIVISIONS_2027: ReadonlyArray<readonly [number, string]> = [
    [40, '06 58 60 62 63 64 65 66 69 73 75 82 94 97 98 99'],
    [50, '14 15 18 26 47 55 56 59 70 71 72 74 78 79 85 86 87 88 91 92 95 96'],
    [70, '11 27 29 32 46 51 53 61 80 84 90 93'],
    [90, '01 03 10 12 21 35 36 81'],
    [110, '02 05 07 08 09 13 16 17 19 20 22 23 24 25 28 30 31 33 37 38 39 41 42 43 49 50 52 68 77'],
];

/** Hundredths of a percent, by division. */
export const ACCIDENT_BP_2027: Readonly<Record<string, number>> = Object.fromEntries(
    DIVISIONS_2027.flatMap(([bp, divisions]) => divisions.split(' ').map((division) => [division, bp])),
);

/** The four digits of an activity code, however it is written (`62.01`, `6201`, `62 01`); null for anything else. */
export function activityDigits(code: string): string | null {
    const digits = code.replace(/[.\s]/g, '');
    return /^\d{4}$/.test(digits) ? digits : null;
}

/** The division an activity code belongs to, or null when it is not a code of four digits. */
export function activityDivision(code: string): string | null {
    return activityDigits(code)?.slice(0, 2) ?? null;
}
