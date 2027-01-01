/**
 * What else a text may mean by its dates and figures, for a note beside words
 * that a person reads anyway (`not-read.ts`). `grounds-reader.ts` takes a text
 * at its word, because it answers for a claim that is dropped without its fact.
 * A note is worth something only while it is seldom wrong, and people write
 * "17.05.", "24ч", "june 15" and "15, 16 and 17 June": whatever such a text may
 * well mean, it is taken to say. So a made-up day can pass where a text holds
 * one that looks alike; none that a text gives in an ordinary way is marked.
 */
import { Grounds, MONTH_NAMES, monthNamed, normal, NUMBER_OF, numbersOf, plain, type Day, type Said } from './grounds-reader';

const TIME = /(?<!\d)(\d{1,2}):(\d{2})(?!\d)/g;
/** "24ч", "750лв", "48h", "€50k": a figure and its unit without a space, and not the 47 inside a word such as "a47k". */
const BEFORE_LETTERS = /(?<![\p{L}\d.,])(\d+(?:[.,]\d+)*)(\p{L}+)/gu;
/** The 45 of "2h45m" and of "1ч45мин", which stands behind a letter. */
const REST_OF_TIME = /(?<=(?<![\p{L}\d.,])(?:\d{1,3}(?:d|h|hrs?|д|дни|ч)){1,2})(\d{1,2})(?=(?:h|hrs?|m|mins?|s|ч|м|мин|с|сек)(?!\p{L}))/giu;
/** A moment as a machine writes it. Its day is read as a date; nobody meant the 17 of its "17T" or its hour in UTC as a figure. */
const STAMP_ALONE = /^\s*\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?\s*$/;
/** An address of a row: a UUID, or an unbroken word of twenty and more letters and digits. */
const ROW_ID = /(?<![\p{L}\p{N}])(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|(?=[a-z]*\d)(?=\d*[a-z])[a-z\d]{20,})(?![\p{L}\p{N}])/giu;
const VERSION = /(?<!\p{L})v(\d+(?:\.\d+)*)/giu;
const DAY = '\\d{1,2}(?:st|nd|rd|th|-(?:ви|ри|ти|и|ма))?';
/** At most a dozen days before one month: more is a table of figures. */
const DAYS = `${DAY}(?:\\s?(?:,|-|/|&|to|and|до|и)\\s?${DAY}){0,11}`;
const DAYS_MONTH = new RegExp(`(?<![\\p{L}\\p{N}])(${DAYS})[\\s./-]{1,2}(?:of\\s)?(${MONTH_NAMES})(?!\\p{L})`, 'giu');
const MONTH_DAYS = new RegExp(`(?<!\\p{L})(${MONTH_NAMES})[\\s./-]{1,2}(${DAYS})(?!\\d)`, 'giu');
const LISTED_DAY = /(\d{1,2})(?:st|nd|rd|th|-(?:ви|ри|ти|и|ма))?/giu;
/** "the 17th", "на 17-ти" */
const DAY_ALONE = /(?<![\p{L}\p{N}.,-])(\d{1,2})(?:st|nd|rd|th|-(?:ви|ри|ти|и|ма|о))(?![\p{L}\p{N}])/giu;
/** "5-7.06" */
const DAYS_NUMBER = /(?<!\d)(\d{1,2})\s?-\s?(\d{1,2})\.(\d{1,2})(?!\d)/g;
/** "06/15/2026", "17.05.", "15/06", "15-06-26"; not the end of a date that begins with its year. */
const PARTS = /(?<!\d|\d{4}[./-])(\d{1,2})([./-])(\d{1,2})(?:\2(\d{4}|\d{2}))?(?!\d)/g;
/** "2026/06/15" */
const YEAR_FIRST = /(?<!\d)(\d{4})[./](\d{1,2})[./](\d{1,2})(?!\d)/g;

const MORE_WORDS: ReadonlyMap<string, number> = new Map([
    ...NUMBER_OF,
    ...Object.entries({ hundred: 100, четиристотин: 400, петстотин: 500, шестстотин: 600, седемстотин: 700, осемстотин: 800, деветстотин: 900, thousand: 1000, хиляда: 1000, хиляди: 1000, one: 1, един: 1, една: 1, едно: 1 }),
]);
const WORD = [...MORE_WORDS.keys()].sort((a, b) => b.length - a.length).join('|');
/** "two hundred and fifty", "сто двадесет и пет" */
const IN_WORDS = new RegExp(`(?<![\\p{L}\\p{N}])(?:${WORD})(?:(?:-|\\s(?:and\\s|и\\s)?)(?:${WORD})){0,7}(?![\\p{L}\\p{N}])`, 'giu');

/** Whether a text can say a figure at all: in digits or in words. */
export const mayHoldFigures = (text: string): boolean => /\d/.test(text) || text.search(IN_WORDS) >= 0;

/** A text without the ids of rows in it: the digits of one say nothing, and every record that is read brings ten. */
export const withoutIds = (text: string): string => text.replace(ROW_ID, ' ');

/** The number that words in a row make up, and each of them alone: "two three" is no 5, and nothing here can tell. */
function valuesInWords(words: string): number[] {
    const each = words.toLowerCase().split(/[\s-]+/).flatMap((w) => MORE_WORDS.get(w) ?? []);
    let whole = 0;
    let part = 0;
    for (const n of each) {
        if (n === 1000) [whole, part] = [whole + (part || 1) * 1000, 0];
        else part = n === 100 && part > 0 && part < 10 ? part * 100 : part + n;
    }
    return [whole + part, ...each];
}

/** The days of a list, and those between the two ends of a span. */
function daysIn(list: string): number[] {
    const found = [...list.matchAll(/\d{1,2}/g)].map((m) => Number(m[0]));
    const spans = [...list.matchAll(/(\d{1,2})[^\d,&/]*?(?:-|to|до)\s?(\d{1,2})/g)].flatMap(([, a, b]) =>
        Array.from({ length: Math.max(0, Math.min(31, Number(b)) - Number(a)) }, (_, i) => Number(a) + i));
    return [...found, ...spans];
}

const isDay = (d: Day): boolean => d.month >= 1 && d.month <= 12 && d.day !== undefined && d.day >= 1 && d.day <= 31;

/** The days and the figures `text` (as `normal` gives it) may mean, beyond what it says word for word. */
function mayAlsoSay(text: string): { readonly days: readonly Day[]; readonly numbers: readonly string[] } {
    const days: Day[] = [];
    const numbers = [...text.matchAll(IN_WORDS)].flatMap((m) => valuesInWords(m[0])).map(String);
    for (const [, h, m] of text.matchAll(TIME)) numbers.push(plain(h!), plain(h!, m), String((Number(h) + 11) % 12 + 1));
    for (const [, figure, unit] of text.matchAll(BEFORE_LETTERS)) {
        const read = numbersOf(figure!);
        numbers.push(...read, ...(/^[kк]$/i.test(unit!) ? read.map((n) => String(Number(n) * 1000)) : []));
    }
    for (const [rest] of text.matchAll(REST_OF_TIME)) numbers.push(plain(rest));
    for (const [, version] of text.matchAll(VERSION)) numbers.push(...numbersOf(version!));
    for (const [, list, month] of text.matchAll(DAYS_MONTH)) days.push(...daysIn(list!).map((day) => ({ month: monthNamed(month!), day })));
    for (const [, month, list] of text.matchAll(MONTH_DAYS)) days.push(...daysIn(list!).map((day) => ({ month: monthNamed(month!), day })));
    for (const [, from, to, month] of text.matchAll(DAYS_NUMBER)) days.push(...daysIn(`${from}-${to}`).map((day) => ({ month: Number(month), day })));
    for (const [, a, mark, b, y] of text.matchAll(PARTS)) {
        // "3-4" is a span. With a slash some write the month first.
        if (mark === '-' && y === undefined) continue;
        const year = y === undefined ? {} : { year: Number(y.length === 2 ? `20${y}` : y) };
        days.push({ day: Number(a), month: Number(b), ...year }, ...(mark === '/' ? [{ day: Number(b), month: Number(a), ...year }] : []));
    }
    for (const [, year, month, day] of text.matchAll(YEAR_FIRST)) days.push({ year: Number(year), month: Number(month), day: Number(day) });
    return { days: days.filter(isDay), numbers };
}

/** What a set of texts gives to stand on where any meaning they may have will do. */
export class LooseGrounds extends Grounds {
    constructor(given: readonly string[]) {
        const texts = given.map(withoutIds);
        super(texts);
        for (const text of texts) {
            if (STAMP_ALONE.test(text)) continue;
            const also = mayAlsoSay(normal(text));
            for (const day of also.days) this.addDay(day);
            for (const n of also.numbers) this.numbers.add(n);
        }
    }

    /**
     * A text without the days that were read and that it says in a way of its own:
     * "October 17, 20 and 24", where only the 17 stands beside the month, and "the
     * 17th", which names none.
     */
    withoutDaysRead(text: string): string {
        const read = (d: string, month?: string): boolean =>
            this.days.some((f) => f.day === Number(d) && (month === undefined || f.month === monthNamed(month)));
        const inList = (all: string, list: string, month: string): string =>
            /[,&/]/.test(list) ? all.replace(list, () => list.replace(LISTED_DAY, (d: string, day: string) => (read(day, month) ? '|' : d))) : all;
        return text
            .replace(DAYS_MONTH, (all: string, list: string, month: string) => inList(all, list, month))
            .replace(MONTH_DAYS, (all: string, month: string, list: string) => inList(all, list, month))
            .replace(DAY_ALONE, (all: string, d: string) => (read(d) ? '|' : all));
    }

    /** "15 June" in a text is the 15 June 2026 of an answer, where 2026 is a year that was read. */
    override hold(item: Said): boolean {
        return super.hold(item) || (item.days ?? []).some((c) =>
            c.year !== undefined && this.numbers.has(String(c.year))
            && this.days.some((f) => f.year === undefined && f.month === c.month && (c.day === undefined || f.day === c.day)));
    }
}
