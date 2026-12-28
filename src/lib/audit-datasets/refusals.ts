/**
 * Why an import of client data stops, by code (Infleqt Audit 6a). `REFUSED` is
 * the file's fault and nothing was stored; `FAILED` is not. The words are the
 * page's. A part that adds a way to stop adds its code here.
 *
 * Pure.
 */

import type { TabularRefusalCode } from '@/lib/tabular/types';

/** What is wrong with one line of the file. */
export const ROW_REFUSAL_CODES = [
    'VALUE_MISSING',
    'NOT_A_NUMBER',
    /** `1,234`: one thousand or one and a bit, and nobody said which. */
    'NUMBER_AMBIGUOUS',
    'NUMBER_TOO_LARGE',
    /** `1,23E+05`: the program that saved the file dropped the digits. */
    'NUMBER_WAS_SHORTENED',
    'NOT_A_DATE',
    'NO_SUCH_DATE',
    'DATE_OUTSIDE_PERIOD',
    'TEXT_TOO_LONG',
    'TEXT_HAS_CONTROL_CHARACTERS',
    /** A spreadsheet turned `1-5` into the first of May. */
    'CODE_IS_A_DATE',
    /** `Общо` where an item stands: added up with the items it is the sum of, it doubles them. */
    'LOOKS_LIKE_A_TOTAL',
    'MOVEMENT_TYPE_UNKNOWN',
    'IN_AND_OUT_BOTH',
    'CURRENCY_DIFFERS',
    'CELL_ERROR',
    'FORMULA_NOT_CALCULATED',
    'CELL_TOO_LONG',
    // The line as a whole
    'ROW_TOO_SHORT',
    'ROW_TOO_LONG',
    'ROW_TOO_LARGE',
    'TEXT_AFTER_QUOTE',
] as const;
export type RowRefusalCode = (typeof ROW_REFUSAL_CODES)[number];

export type DatasetRefusedCode =
    | 'NO_ROWS'
    | 'HAS_REFUSED_ROWS'
    | 'SAME_AS_EXISTING'
    /** The file's headers are not the ones the auditor mapped. */
    | 'HEADER_CHANGED'
    /**
     * A workbook's column holds days and days written as text with slashes, and no
     * day is above the 12th: what Excel leaves of a file whose day and month it swapped.
     */
    | 'DAYS_MAY_BE_SWAPPED'
    /** The file cannot be read as a table, or is over a limit. */
    | TabularRefusalCode;

export type DatasetFailedCode =
    | 'SOURCE_FILE_GONE'
    | 'SOURCE_CHANGED'
    | 'DOES_NOT_ADD_UP'
    | 'AUDIT_CLOSED'
    | 'REQUEST_NOT_ACCEPTED'
    | 'IMPORTER_NOT_AUTHORISED'
    /** The same data was sealed by another import while this one was loading. */
    | 'SAME_AS_EXISTING'
    /** It was cut off ten times in a row without storing one batch more. */
    | 'STOPPED_REPEATEDLY'
    /** With what the workspace already holds, its lines are over the limit. */
    | 'WORKSPACE_FULL'
    /** Storing it would leave too little of the server's disk. Nothing an auditor can change. */
    | 'NO_DISK_ROOM'
    | 'UNEXPECTED';

/**
 * Said on a complete dataset for good. After a colon stands the field it is
 * about, or how many lines; `DAYS_OF_TWO_KINDS` has the field, how many of its
 * days are a workbook's own, and how many are text.
 */
export type DatasetWarning =
    | 'AMOUNTS_WORKED_OUT'
    | 'VALUES_MISSING'
    | 'VALUES_ROUNDED'
    | 'ROWS_LEFT_OUT'
    | 'LEV_AFTER_CHANGEOVER'
    | 'SAME_FILE_ALREADY_IMPORTED'
    /** A code page cannot be told for sure: every byte is a letter in each of them. */
    | 'ENCODING_GUESSED'
    | `HIDDEN_ROWS:${number}`
    | `AMOUNT_SIGN_DIFFERS:${number}`
    /** More than twice, or less than half, of the quantity times the price. */
    | `AMOUNT_FAR_FROM_PRICE:${number}`
    /** Most of what goes out raises the stock, or most of what comes in lowers it. */
    | `OUT_ABOVE_ZERO:${number}`
    | `IN_BELOW_ZERO:${number}`
    /** The last line's quantity or amount is the sum of the lines above it. */
    | `LAST_ROW_IS_THE_SUM:${string}`
    /** A money column's own header names another currency, or VAT the other way. */
    | `HEADER_SAYS_OTHER_CURRENCY:${string}`
    | `HEADER_SAYS_OTHER_VAT:${string}`
    | `DAYS_OF_TWO_KINDS:${string}:${number}:${number}`
    | `ZERO_COLUMN:${string}`;

/** Codes about a limit: the place after the colon is that limit, not a line. */
const ABOUT_A_LIMIT: readonly string[] = ['TABULAR_TOO_MANY_ROWS', 'TABULAR_FILE_TOO_LARGE'] satisfies TabularRefusalCode[];

/** What a `TabularRefusal` is about, as `withPlace` keeps it. */
export function placeOf(code: TabularRefusalCode, detail: { line?: number; limit?: number }): number | undefined {
    return ABOUT_A_LIMIT.includes(code) ? detail.limit : detail.line;
}

/**
 * Why a dataset ended is kept as its code, with what it is about after a colon
 * where that is known: a line of the file, a limit, the lines the workspace holds
 * (`WORKSPACE_FULL`), or for `SAME_AS_EXISTING` the dataset with the same data.
 */
export function withPlace(code: DatasetRefusedCode | DatasetFailedCode, place: number | string | undefined): string {
    return place === undefined ? code : `${code}:${place}`;
}

export interface EndPlace {
    code: string;
    line: number | null;
    limit: number | null;
    held: number | null;
    datasetId: string | null;
}

export function splitPlace(stored: string): EndPlace {
    const at = stored.indexOf(':');
    const none = { line: null, limit: null, held: null, datasetId: null };
    if (at === -1) return { code: stored, ...none };
    const [code, place] = [stored.slice(0, at), stored.slice(at + 1)];
    if (code === 'SAME_AS_EXISTING') return { code, ...none, datasetId: place };
    if (code === 'WORKSPACE_FULL') return { code, ...none, held: Number(place) };
    return ABOUT_A_LIMIT.includes(code) ? { code, ...none, limit: Number(place) } : { code, ...none, line: Number(place) };
}
