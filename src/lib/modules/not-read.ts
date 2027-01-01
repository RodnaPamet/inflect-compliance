/**
 * What an answer in free text says that stands in nothing it was made from (gate
 * H7 of the Islestone module). Code decides, never a model.
 *
 * An answer written for reading names no fact beside each sentence, so it cannot
 * be held to them as a module's question is (`question-grounds.ts`), and most of
 * what a person asks for has to be worked out: "3 of these 12 are late". So
 * nothing here refuses an answer. It names the record keys, the dates and the
 * figures nobody can find in what was read, for the window to show beside it.
 *
 * WHAT IS LEFT ALONE, because a right answer has it too: a number in words, a
 * weekday, a time of day, an id, a version or another word that holds a digit; a whole
 * number no larger than the records that were read (they may have been counted),
 * or that numbers a key that was read ("ENG-12, 13"); the days between today and
 * a date that was read, and yesterday's and tomorrow's own dates; a share or a
 * decimal that is one that was read, written as a percentage or rounded; and
 * whatever a text that was read may well mean by its dates and figures
 * (`grounds-loosely.ts`). A key counts only where its first part is one of a key
 * that was read: `ISO-27001` is no work item.
 *
 * WHAT IT CANNOT SEE: a figure that was read, said of the wrong thing; an invented
 * count that is small enough; and every claim that holds no figure at all.
 */
import { LooseGrounds, mayHoldFigures, withoutIds } from './grounds-loosely';
import { normal, numbersOf, plain, saidIn, type Said } from './grounds-reader';

export interface WhatWasRead {
    /** The results of the tools, as data, with the arguments each was asked with. */
    readonly results: readonly unknown[];
    /** Every other text the answer may repeat: the question, the conversation, the page. */
    readonly texts: readonly string[];
    /** When what was read was written, changed or is due: each says its day, and no hour. A record made at 05:04 says no 5. */
    readonly moments?: readonly Date[];
    /** The reader's day, `YYYY-MM-DD`. */
    readonly today?: string;
}

/** A person reads these one by one; an answer with more of them says enough with the first. */
export const MAX_NOT_READ = 8;
/** Steps, options and spans of time are counted without a list to count. */
const SMALL_NUMBER = 10;
/** What a result may hold and still be read whole. The longest one a tool returns is far below. */
const MAX_VALUES = 200_000;

const DAY_MS = 86_400_000;
const RECORD_KEY = /^(\p{Lu}[\p{Lu}\p{N}]*)-\d+$/u;
const KEYS_IN = /(?<![\p{L}\p{N}])(\p{Lu}[\p{Lu}\p{N}]*)-(\d+)(?![\p{L}\p{N}])/gu;
/** "1." and "2)" at the start of a line, also in a heading or in bold, number the answer's own list; "24/7" is a word. */
const NO_FIGURE = /^[ \t>#*_]*\d{1,3}[.)](?=[\s*_])|(?<![\d/])24\/7(?![\d/])/gmu;
const HOUR_12 = '(?:0?\\d|1[0-2])(?:[.:][0-5]\\d)?';
const HOUR_24 = '(?:[01]?\\d|2[0-3])(?:[.:][0-5]\\d)?';
/** "at 11 AM", "from 11 to 12 pm"; "в 14 ч.", "към 14.30 часа", "от 14 до 16 ч.": a time of day. "14 часа" alone is fourteen hours. */
const TIME_OF_DAY = new RegExp(
    `(?<![\\p{L}\\p{N}.,:])(?:${HOUR_12} ?(?:-|to|and) ?)?${HOUR_12}(?= ?[ap]\\.?m(?![\\p{L}\\p{N}]))`
        + `|(?<=(?<![\\p{L}\\p{N}])(?:(?:в|към) |(?:от|между) (?=${HOUR_24} ?(?:-|до|и) ?\\d)))(?:${HOUR_24} ?(?:-|до|и) ?)?${HOUR_24}(?= ?(?:ч|часа)(?![\\p{L}\\p{N}]))`,
    'giu',
);
const AGAINST = '(?<![\\p{L}\\p{N}.,]|(?<!\\d)-)\\d+(?:[.,]\\d+)*';
/** "77лв", "48h", "5 to 48ч": a figure written against its unit is the figure it is with a space between them. */
const AGAINST_ITS_UNIT = new RegExp(
    `${AGAINST}(?=(?:ч|час[аъ]?|h|hrs?|hours?|д|дни|ден|d|days?|м|мин|min|mins|minutes?|седмици|weeks?|лв|лева|bgn|eur|euro|евро|usd|кг|kg|км|km|мм|mm|см|cm|mb|gb|tb|мб|гб)(?![\\p{L}\\p{N}]))`,
    'giu',
);
/** "77k", "€1.2k": thousands. */
const THOUSANDS = new RegExp(`(${AGAINST})[kк](?![\\p{L}\\p{N}])`, 'giu');
/** What makes a figure a share of a hundred. */
const PER_CENT = ['%', ' %', ' percent', ' per cent', ' процент', ' на сто'];
const STAMP = /^(\d{4}-\d{2}-\d{2})T(\d{2}):\d{2}/;

/** Every text and number of a result, and how many records its longest list holds. */
function valuesOf(result: unknown): { values: string[]; records: number } {
    const values: string[] = [];
    let records = 0;
    const waiting: unknown[] = [result];
    while (waiting.length > 0 && values.length < MAX_VALUES) {
        const value = waiting.pop();
        if (typeof value === 'string' || typeof value === 'number') values.push(String(value));
        else if (Array.isArray(value)) {
            records = Math.max(records, value.length);
            for (const v of value) waiting.push(v);
        } else if (typeof value === 'object' && value !== null) for (const v of Object.values(value)) waiting.push(v);
    }
    return { values, records };
}

const dayAt = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** A moment is another day in half the world: the ones it may be for the reader. */
function daysOfStamp(value: string): string[] {
    const [, day, hour] = STAMP.exec(value) ?? [];
    if (day === undefined) return [];
    const at = Date.parse(`${day}T00:00:00Z`);
    if (Number.isNaN(at)) return [];
    return Number(hour) < 12 ? [dayAt(at - DAY_MS)] : [dayAt(at + DAY_MS)];
}

/** The days a moment may be, wherever the reader is. */
function daysOfMoment(at: Date): string[] {
    const stamp = at.toISOString();
    return [stamp.slice(0, 10), ...daysOfStamp(stamp)];
}

/** Today, and the days a person calls yesterday and tomorrow. */
function daysAround(today: string | undefined): string[] {
    const at = Date.parse(`${today}T00:00:00Z`);
    return Number.isNaN(at) ? [] : [at - DAY_MS, at, at + DAY_MS].map(dayAt);
}

/** How many days lie between today and each day that was read. */
function daysFrom(today: string | undefined, values: Iterable<string>): Set<number> {
    const between = new Set<number>();
    const from = Date.parse(`${today}T00:00:00Z`);
    if (today === undefined || Number.isNaN(from)) return between;
    for (const value of values) {
        const at = /^\d{4}-\d{2}-\d{2}(?=$|T)/.exec(value);
        const day = at === null ? NaN : Date.parse(`${at[0]}T00:00:00Z`);
        if (!Number.isNaN(day)) between.add(Math.abs(Math.round((day - from) / DAY_MS)));
    }
    return between;
}

/**
 * Whether a figure is one of `figures` in another form: rounded to as many places
 * as it has, or, where a percent sign stands behind it, a share. An estimate of
 * 12.5 does not stand for 1,250, nor a position of 1 for 100 euro.
 */
function isOneOf(figure: string, figures: readonly number[], share: boolean): boolean {
    const places = figure.split('.')[1]?.length ?? 0;
    const n = Number(figure);
    return figures.some((f) => (share && (f <= 1 || !Number.isInteger(f)) ? [f, f * 100] : [f]).some((g) => Math.abs(g - n) < 0.5 * 10 ** -places + 1e-9));
}

/** "77k" for 77,400, which is as near as thousands say it; and "4k" or "10k", which are words as often. */
function inThousands(figure: string, held: (n: string) => boolean, figures: readonly number[]): boolean {
    return numbersOf(figure).some((n) => {
        const half = 500 * 10 ** -(n.split('.')[1]?.length ?? 0);
        const whole = Math.round(Number(n) * 1000);
        return Number(n) <= SMALL_NUMBER || held(String(whole)) || figures.some((f) => Math.abs(f - whole) <= half);
    });
}

/** What `answer` says and `read` holds nowhere, as the answer writes it: each once, in its order, at most `MAX_NOT_READ`. */
export function notReadIn(answer: string, read: WhatWasRead): string[] {
    const written = normal(withoutIds(answer).replace(NO_FIGURE, ' ')).replace(TIME_OF_DAY, ' | ').replace(AGAINST_ITS_UNIT, '$& ');
    if (!/\d/.test(written)) return [];

    const found = read.results.map(valuesOf);
    const records = Math.max(SMALL_NUMBER, found.reduce((sum, f) => sum + f.records, 0));
    const values = [...new Set([...found.flatMap((f) => f.values), ...read.texts])].filter(mayHoldFigures);
    const days = (read.moments ?? []).flatMap(daysOfMoment);
    const grounds = new LooseGrounds([...values, ...values.flatMap(daysOfStamp), ...days, ...daysAround(read.today)]);
    const keys = values.flatMap((v) => [...normal(v).matchAll(KEYS_IN)]);
    const [prefixes, keyNumbers] = [new Set(keys.map((k) => k[1]!)), new Set(keys.map((k) => plain(k[2]!)))];
    const figures = values.map(Number).filter(Number.isFinite);
    const between = daysFrom(read.today, [...values, ...days]);
    const text = grounds.withoutDaysRead(written);
    const claims = saidIn(text.replace(THOUSANDS, ' | ')).filter((said) => /\d/.test(said.as));

    const stands = (said: Said): boolean => {
        if (grounds.hold(said)) return true;
        if (said.fault === 'KEY_NOT_IN_FACTS') return !prefixes.has(RECORD_KEY.exec(said.as)?.[1] ?? '');
        if (said.numbers === undefined) return !(said.days ?? []).some((d) => d.day !== undefined || d.year !== undefined);
        const share = PER_CENT.some((sign) => text.includes(`${said.as}${sign}`));
        return said.numbers.length === 0 || said.numbers.some((n) => {
            // As it is written: "5,000" may be a 5 with three decimals, and nobody counted that.
            const whole = /^\D*\d+\D*$/.test(said.as);
            return (whole && (Number(n) <= records || between.has(Number(n)) || keyNumbers.has(n))) || isOneOf(n, figures, share);
        });
    };
    // One day written two ways is one thing to look at, and so is one phrase that says two.
    const missing = new Map<string, string>();
    for (const said of claims) {
        const as = said.as.trim().replace(/[.,]$/, '');
        const day = said.days?.[0];
        const what = said.numbers?.[0] ?? (day === undefined ? as : `${day.month}/${day.day ?? ''}`);
        if (!stands(said) && !missing.has(what)) missing.set(what, as);
    }
    for (const [as, figure] of text.matchAll(THOUSANDS)) {
        if (!inThousands(figure!, (n) => grounds.hold({ fault: 'NUMBER_NOT_IN_FACTS', as, numbers: [n] }), figures)) missing.set(as, as);
    }
    return [...new Set(missing.values())].sort((a, b) => text.indexOf(a) - text.indexOf(b)).slice(0, MAX_NOT_READ);
}
