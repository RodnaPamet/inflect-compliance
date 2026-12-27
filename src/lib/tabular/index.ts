/**
 * Reading a table somebody uploaded: CSV and .xlsx through one row interface,
 * a piece of the file at a time. Server only; a browser module imports
 * `./types`, `./csv-text` or `./values`, which hold no Node built-in.
 *
 *     const file = await openTabular(() => storage.readStream(key), { bytes });
 *     try {
 *         for await (const row of file.rows({ headerLine: 3 })) { … }
 *     } finally {
 *         await file.close();
 *     }
 */
export { openTabular, kindOf, type TabularFile, type TabularKind, type TabularOpenOptions } from './open';
export type { TabularSource } from './bytes';
export type { CsvShape } from './csv';
export { CSV_DELIMITERS, CSV_ENCODINGS, type CsvDelimiter, type CsvEncoding } from './csv-text';
export type { TabularSheet } from './xlsx';
export * from './types';
export {
    DAY_FORMATS,
    dayCell,
    decimalCell,
    parseDay,
    parseDecimal,
    type DayFormat,
    type DayRefusal,
    type DayResult,
    type DecimalOptions,
    type DecimalRefusal,
    type DecimalResult,
    type DecimalStyle,
} from './values';
