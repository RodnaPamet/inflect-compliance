/**
 * Reading an amount or a day out of a cell, exactly or not at all.
 *
 * An amount is decimal text from start to end: no floating point touches it.
 * Where the text could mean two different amounts (`1,234` is one thousand in
 * London and one and a bit in Sofia) it is refused by name, unless the caller
 * says which convention the column is in.
 *
 * A formula-like cell (`=1+1`, `+cmd|…`) is text like any other: nothing here or
 * in the readers evaluates one.
 *
 * Pure, with no Node built-in.
 */
import type { TabularRow } from './types';

/**
 * Marks that show nothing. Not the three that turn round what stands after them:
 * `123` behind one of those is seen as `321`, so the cell is refused.
 */
const UNSEEN = /(?![\u202b\u202e\u2067])\p{Default_Ignorable_Code_Point}/gu;

/** A cell of an amount or a day as it is seen. */
export const asSeen = (text: string) => text.replace(UNSEEN, '').trim();

// ─── Amounts ───

/** Which character starts the decimals: `1 234,56` is `comma`, `1,234.56` is `point`. */
export type DecimalStyle = 'comma' | 'point';

export type DecimalRefusal =
    | 'EMPTY'
    | 'NOT_A_NUMBER'
    /** One separator with three digits after it, which could group or start the decimals. */
    | 'AMBIGUOUS_GROUPING'
    /** Groups that are not of three digits, or a separator the stated style does not have. */
    | 'BAD_GROUPING'
    /** `1,23E+05`: the program that saved the file dropped the digits. */
    | 'SCIENTIFIC_NOTATION'
    | 'TOO_MANY_DECIMALS'
    | 'TOO_LARGE';

export interface DecimalOptions {
    /** The column's convention. Absent, only text with one possible reading is read. */
    style?: DecimalStyle;
    /** 6 by default. Zeros at the end do not count. */
    maxDecimals?: number;
    /** Digits before the decimals; 15 by default. */
    maxWholeDigits?: number;
    /** What to do with more decimals than that: refuse (the default), or round half away from zero and say so. */
    extraDecimals?: 'refuse' | 'round';
}

export type DecimalResult =
    | {
          ok: true;
          /** `-1234.5`: a point, no grouping, no zeros at either end, never `-0`. */
          value: string;
          /** The convention the text shows, or null when it shows none (`1234`). */
          style: DecimalStyle | null;
          rounded?: true;
      }
    | { ok: false; reason: DecimalRefusal };

/**
 * `digits` without the zeros at its end. Not `replace(/0+$/, '')`, which starts
 * again at every zero: a cell of 32,000 zeros and a 1 takes it half a second.
 */
export function withoutTrailingZeros(digits: string): string {
    let end = digits.length;
    while (end > 0 && digits.charCodeAt(end - 1) === 48) end--;
    return digits.slice(0, end);
}

const GROUPED_BY_SPACE = /^\d{1,3}(?:[\p{Zs}'\u2019]\d{3})+$/u;
const refuse = (reason: DecimalRefusal): DecimalResult => ({ ok: false, reason });

export function parseDecimal(text: string, options: DecimalOptions = {}): DecimalResult {
    let body = asSeen(text);
    if (body === '') return refuse('EMPTY');

    let negative = false;
    const bracketed = /^\((.*)\)$/.exec(body);
    const trailing = bracketed ? null : /^(.*\d)\s?[-\u2212]$/.exec(body);
    if (bracketed) {
        negative = true;
        body = bracketed[1]!.trim();
    } else if (trailing) {
        negative = true;
        body = trailing[1]!;
    } else {
        const sign = /^([-+\u2212])\s?/.exec(body);
        if (sign) {
            negative = sign[1] !== '+';
            body = body.slice(sign[0].length);
        }
    }
    if (/^[\d.,]*\d[eE][+-]?\d+$/.test(body)) return refuse('SCIENTIFIC_NOTATION');
    // What is left is digits and separators, and it ends in a digit.
    if (!/^[\d.,][\d.,\p{Zs}'\u2019]*$/u.test(body) || !/\d$/.test(body)) return refuse('NOT_A_NUMBER');

    const split = splitDecimals(body, options.style);
    if (typeof split === 'string') return refuse(split);

    let whole = split.whole.replace(/^0+(?=\d)/, '') || '0';
    let decimals = withoutTrailingZeros(split.decimals);
    let rounded = false;
    const maxWholeDigits = options.maxWholeDigits ?? 15;
    // Asked before any arithmetic: a cell may hold thousands of digits.
    if (whole.length > maxWholeDigits) return refuse('TOO_LARGE');
    const maxDecimals = options.maxDecimals ?? 6;
    if (decimals.length > maxDecimals) {
        if (options.extraDecimals !== 'round') return refuse('TOO_MANY_DECIMALS');
        rounded = true;
        const up = decimals.charCodeAt(maxDecimals) >= 53;
        const kept = (BigInt(whole + decimals.slice(0, maxDecimals)) + BigInt(up ? 1 : 0)).toString().padStart(maxDecimals + 1, '0');
        whole = kept.slice(0, kept.length - maxDecimals);
        decimals = withoutTrailingZeros(kept.slice(kept.length - maxDecimals));
        // 999,9999995 has a digit more once rounded.
        if (whole.length > maxWholeDigits) return refuse('TOO_LARGE');
    }
    const zero = whole === '0' && decimals === '';
    const value = `${negative && !zero ? '-' : ''}${whole}${decimals === '' ? '' : `.${decimals}`}`;
    return rounded ? { ok: true, value, style: split.style, rounded: true } : { ok: true, value, style: split.style };
}

/** The digits before and after the decimal separator, or why there is no telling. */
function splitDecimals(body: string, stated: DecimalStyle | undefined): { whole: string; decimals: string; style: DecimalStyle | null } | DecimalRefusal {
    const commas = body.split(',').length - 1;
    const points = body.split('.').length - 1;
    const separatorOf = (style: DecimalStyle) => (style === 'comma' ? ',' : '.');
    const styleOf = (separator: string): DecimalStyle => (separator === ',' ? 'comma' : 'point');

    let style: DecimalStyle | null = stated ?? null;
    let shown: DecimalStyle | null = null;
    if (commas > 0 && points > 0) {
        // The one further on starts the decimals.
        shown = body.lastIndexOf(',') > body.lastIndexOf('.') ? 'comma' : 'point';
    } else if (commas + points > 1) {
        // The same one twice groups, so the decimals would start with the other.
        shown = commas > 0 ? 'point' : 'comma';
    } else if (commas + points === 1) {
        const separator = commas > 0 ? ',' : '.';
        const [before, after] = body.split(separator) as [string, string];
        const couldGroup = after.length === 3 && /^[1-9]\d{0,2}$/.test(before);
        if (!couldGroup) shown = styleOf(separator);
        else if (stated === undefined) return 'AMBIGUOUS_GROUPING';
    }
    if (style !== null && shown !== null && shown !== style) return 'BAD_GROUPING';
    style ??= shown;

    const decimalAt = style === null ? -1 : body.lastIndexOf(separatorOf(style));
    const front = decimalAt === -1 ? body : body.slice(0, decimalAt);
    const decimals = decimalAt === -1 ? '' : body.slice(decimalAt + 1);
    if (!/^\d*$/.test(decimals)) return 'BAD_GROUPING';
    if (/^\d*$/.test(front)) return { whole: front, decimals, style: shown };
    const group = style === null ? null : style === 'comma' ? /^\d{1,3}(?:\.\d{3})+$/ : /^\d{1,3}(?:,\d{3})+$/;
    if (GROUPED_BY_SPACE.test(front) && new Set(front.replace(/\d/g, '')).size === 1) return { whole: front.replace(/\D/g, ''), decimals, style: shown };
    if (group?.test(front)) return { whole: front.replace(/\D/g, ''), decimals, style: shown };
    return 'BAD_GROUPING';
}

/**
 * The amount in a row's cell (0-based). A workbook's number is always written
 * with a point, whatever convention its text cells are in, so `style` is asked
 * of text alone. Prefer this to `parseDecimal` on a cell: `1.234` from a number
 * cell is not ambiguous.
 */
export function decimalCell(row: TabularRow, column: number, options: DecimalOptions = {}): DecimalResult {
    const text = row.cells[column] ?? '';
    return row.types?.[column] === 'number' ? parseDecimal(text, { ...options, style: 'point' }) : parseDecimal(text, options);
}

// ─── Codes ───

/** A cell as the workbook shows it, where only zeros in front are the difference. */
export function shownText(row: TabularRow, at: number): string {
    const text = row.cells[at] ?? '';
    const digits = row.zeroFilled?.[at];
    return digits !== undefined && /^\d+$/.test(text) ? text.padStart(digits, '0') : text;
}

// ─── Days ───

export const DAY_FORMATS = ['dd.mm.yyyy', 'yyyy-mm-dd', 'dd/mm/yyyy', 'mm/dd/yyyy'] as const;
export type DayFormat = (typeof DAY_FORMATS)[number];

export type DayRefusal =
    | 'EMPTY'
    /** Not written in the stated format; a two-digit year is not. */
    | 'NOT_A_DAY'
    /** Written in it, but no day of the calendar: `31.02.2026`. */
    | 'IMPOSSIBLE_DAY';

export type DayResult = { ok: true; value: string } | { ok: false; reason: DayRefusal };

const DAY_SHAPE: Record<DayFormat, { shape: RegExp; year: number; month: number; day: number }> = {
    'dd.mm.yyyy': { shape: /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:\s?г\.?)?$/, day: 1, month: 2, year: 3 },
    'yyyy-mm-dd': { shape: /^(\d{4})-(\d{1,2})-(\d{1,2})$/, year: 1, month: 2, day: 3 },
    'dd/mm/yyyy': { shape: /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/, day: 1, month: 2, year: 3 },
    'mm/dd/yyyy': { shape: /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/, month: 1, day: 2, year: 3 },
};

/**
 * A day written in the stated format, as `yyyy-mm-dd`. The format is stated, not
 * found: `03/04/2026` is a day in two of them. A time of day after it is left
 * out; one with a time zone is refused, because the day may be another there.
 */
export function parseDay(text: string, format: DayFormat): DayResult {
    const body = asSeen(text).replace(/[T ]([01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:[.,]\d+)?)?$/, '');
    if (body === '') return { ok: false, reason: 'EMPTY' };
    const { shape, year, month, day } = DAY_SHAPE[format];
    const m = shape.exec(body);
    if (!m) return { ok: false, reason: 'NOT_A_DAY' };
    const value = `${m[year]}-${m[month]!.padStart(2, '0')}-${m[day]!.padStart(2, '0')}`;
    const at = new Date(`${value}T00:00:00Z`);
    // A day the calendar does not have is not a date, or rolls over to another.
    if (Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== value || m[year] === '0000') return { ok: false, reason: 'IMPOSSIBLE_DAY' };
    return { ok: true, value };
}

/** The day in a row's cell (0-based): a workbook's own day as it is, text in the stated format. */
export function dayCell(row: TabularRow, column: number, format: DayFormat): DayResult {
    const text = row.cells[column] ?? '';
    return row.types?.[column] === 'day' ? { ok: true, value: text } : parseDay(text, format);
}
