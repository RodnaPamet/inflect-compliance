/**
 * How a paper made in a rehearsal workspace says so (Inflect Business P27).
 * Pure, and safe in the browser.
 *
 * The line stands first and last on the paper, in both languages, so neither
 * end of a page torn or copied on its own reads as a real document.
 */
export const REHEARSAL_MARK = 'ТЕСТ - НЕ Е ИСТИНСКИ ДОКУМЕНТ / TEST - NOT A REAL DOCUMENT';

/** Text made in a rehearsal, marked at both ends. Any other text as it is. */
export function markedText(text: string, rehearsal: boolean): string {
    return rehearsal ? `${REHEARSAL_MARK}\n${text}${REHEARSAL_MARK}\n` : text;
}

/** The rows of a sheet made in a rehearsal, marked at both ends. */
export function markedRows<T>(rows: readonly (readonly T[])[], rehearsal: boolean): (readonly (T | string)[])[] {
    return rehearsal ? [[REHEARSAL_MARK], ...rows, [REHEARSAL_MARK]] : [...rows];
}
