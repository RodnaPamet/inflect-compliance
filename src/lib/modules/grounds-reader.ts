/**
 * What a text says that can be looked up, and what a set of texts gives it to
 * stand on: every number, date and key, in the ways English and Bulgarian write
 * them (Islestone module 7.9). `question-grounds.ts` holds the claims of a
 * question's answer to it, and `not-read.ts` the answers and drafts that have no
 * claims.
 *
 * Both sides are read by the same reader, so a figure written the way its source
 * has it is always found. Beyond that it knows the ways the two languages write
 * the same thing: `2026-12-05`, `5.12.2026 г.`, `5 December 2026`; `1,234` and
 * `1 234`; `five` and `петима`. What a text only may mean is `grounds-loosely.ts`.
 */

/** A day, or as much of one as a text gives. */
export interface Day {
    readonly year?: number;
    readonly month: number;
    readonly day?: number;
}

/** One thing a text says that can be looked up. Any of its readings will do. */
export interface Said {
    readonly fault: 'NUMBER_NOT_IN_FACTS' | 'DATE_NOT_IN_FACTS' | 'KEY_NOT_IN_FACTS';
    /** As the text writes it. Two days of one phrase ("5 to 7 June") have the phrase in common. */
    readonly as: string;
    readonly days?: readonly Day[];
    readonly weekday?: number;
    readonly numbers?: readonly string[];
    /** The very same word or key, lower-cased. */
    readonly word?: string;
}

type Found = Omit<Said, 'as'>;

// Word edges for both alphabets: `\b` knows ASCII letters alone.
const START = '(?<![\\p{L}\\p{N}])';
const END = '(?![\\p{L}\\p{N}])';

const MONTHS: readonly (readonly string[])[] = [
    ['january', 'jan', 'януари', 'яну', 'ян'],
    ['february', 'feb', 'февруари', 'фев'],
    ['march', 'mar', 'март', 'мар'],
    ['april', 'apr', 'април', 'апр'],
    ['may', 'май'],
    ['june', 'jun', 'юни'],
    ['july', 'jul', 'юли'],
    ['august', 'aug', 'август', 'авг'],
    ['september', 'sept', 'sep', 'септември', 'септ', 'сеп'],
    ['october', 'oct', 'октомври', 'окт'],
    ['november', 'nov', 'ноември', 'ноем', 'ное'],
    ['december', 'dec', 'декември', 'дек'],
];
const MONTH_OF = new Map(MONTHS.flatMap((names, i) => names.map((name) => [name, i + 1] as const)));
/** Words of their own as well ("it may slip", "май" for "it seems"): a month only beside a day or a year. */
const ALSO_A_WORD: ReadonlySet<string> = new Set(['may', 'май', 'march', 'mar', 'мар', 'jan', 'ян']);
const longestFirst = (words: Iterable<string>): string => [...words].sort((a, b) => b.length - a.length).join('|');
/** Every name of a month, for a pattern. */
export const MONTH_NAMES = longestFirst(MONTH_OF.keys());
const MONTH = `(${MONTH_NAMES})\\.?`;
/** The month one of {@link MONTH_NAMES} names, however it is written. */
export const monthNamed = (name: string): number => MONTH_OF.get(name.toLowerCase())!;

/** The month a word names. An English one is written with a capital, or it is another word. */
function monthOf(word: string): number | null {
    if (/^[a-z]/.test(word)) return null;
    return MONTH_OF.get(word.toLowerCase()) ?? null;
}

/** Sunday first, as `Date#getUTCDay` counts. The Bulgarian stem and its articles. */
const WEEKDAYS = ['sunday|неделя(?:та)?', 'monday|понеделник(?:а|ът)?', 'tuesday|вторник(?:а|ът)?', 'wednesday|сряда(?:та)?', 'thursday|четвъртък(?:а|ът)?', 'friday|петък(?:а|ът)?', 'saturday|събота(?:та)?'].map(
    (names) => new RegExp(`^(?:${names})$`, 'iu'),
);
const WEEKDAY = new RegExp(`${START}(?:(?:sun|mon|tues|wednes|thurs|fri|satur)day(?=s?${END})|(?:неделя|понеделник|вторник|сряда|четвъртък|петък|събота)(?:та|ът|а)?${END})`, 'giu');

/** Numbers in words, with the forms Bulgarian has for people and with the article. "One" is left out: it is a pronoun in both languages. */
const NUMBER_WORDS: Readonly<Record<string, string>> = {
    0: 'zero нула',
    2: 'two два две двама двете двата двамата',
    3: 'three три трима трите тримата',
    4: 'four четири четирима четирите четиримата',
    5: 'five пет петима петте петимата',
    6: 'six шест шестима шестте шестимата',
    7: 'seven седем седмина седемте седмината',
    8: 'eight осем осмина осемте',
    9: 'nine девет деветима деветте',
    10: 'ten десет десетима десетте',
    11: 'eleven единадесет единайсет единадесетте единайсетте',
    12: 'twelve дванадесет дванайсет дванадесетте дванайсетте',
    13: 'thirteen тринадесет тринайсет',
    14: 'fourteen четиринадесет четиринайсет',
    15: 'fifteen петнадесет петнайсет',
    16: 'sixteen шестнадесет шестнайсет',
    17: 'seventeen седемнадесет седемнайсет',
    18: 'eighteen осемнадесет осемнайсет',
    19: 'nineteen деветнадесет деветнайсет',
    20: 'twenty двадесет двайсет',
    30: 'thirty тридесет трийсет',
    40: 'forty четиридесет четирийсет',
    50: 'fifty петдесет',
    60: 'sixty шестдесет шейсет',
    70: 'seventy седемдесет',
    80: 'eighty осемдесет',
    90: 'ninety деветдесет',
    100: 'сто',
    200: 'двеста',
    300: 'триста',
};
export const NUMBER_OF: ReadonlyMap<string, number> = new Map(Object.entries(NUMBER_WORDS).flatMap(([n, words]) => words.split(' ').map((word) => [word, Number(n)] as const)));
/** Only after a ten: "twenty-one", "двадесет и един". */
const ONE = 'one|един|една|едно';
const NUMBER_WORD = new RegExp(`${START}(${longestFirst(NUMBER_OF.keys())})(?:(?:-|\\s| и )(${longestFirst([...NUMBER_OF.keys(), ...ONE.split('|')])}))?${END}`, 'giu');
/** A size or a day in words that no figure stands for: the fact must have the same word. */
const SAME_WORD = new RegExp(
    `${START}(?:hundreds?|thousands?|millions?|billions?|dozens?|half|twice|doubled?|tripled?|хиляд[аи]|милион[аи]?|милиард[аи]?|половин(?:а|ата)?|дузина|десетки|стотици|двойно|тройно)${END}`,
    'giu',
);
const DAY_WORD = new RegExp(`${START}(?:yesterday|today|tomorrow|вчера|днес|утре)${END}`, 'giu');

const DAY = '(\\d{1,2})(?:st|nd|rd|th|-(?:ви|ри|ти|и|ма))?';
const YEAR = '(\\d{4})(?!\\d)';
const ISO = /(?<![\p{L}\p{N}])(\d{4})-(\d{1,2})(?:-(\d{1,2})(?:[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?)?(?![\p{N}])/gu;
const DAY_FIRST = /(?<![\p{L}\p{N}]|\d[.,])(\d{1,2})([./-])(\d{1,2})\2(\d{4}|\d{2})(?!\d|\.\d)/gu;
/** "от 17 на 24 септември" says two days, as "from 17 to 24 September" does; "5 на 24 септември" says how many there were on one. */
const MOVED_TO = '(?<=(?<![\\p{L}\\p{N}])от \\d{1,2}(?:-(?:ви|ри|ти|и|ма))? )на';
/** Not the 12 of `ENG-12`, where "ENG-12 to 3 March" would say two days. */
const DAY_MONTH = new RegExp(`(?<![\\p{L}\\p{N}]|\\d[.,]|[\\p{L}\\p{N}]-)(?:${DAY}\\s?(?:-|to|and|до|и|${MOVED_TO})\\s?)?${DAY}\\s?(?:of\\s)?${MONTH}(?:,?\\s${YEAR})?${END}`, 'giu');
const MONTH_DAY = new RegExp(`${START}${MONTH}\\s${DAY}(?:\\s?(?:-|to|and)\\s?${DAY})?(?:,?\\s${YEAR})?(?![\\p{L}\\p{N}]|[.,]\\d)`, 'giu');
const MONTH_YEAR = new RegExp(`${START}${MONTH},?\\s${YEAR}`, 'giu');
const MONTH_ALONE = new RegExp(`${START}${MONTH}${END}`, 'giu');
const TIME = /(?<![\p{L}\p{N}:])(\d{1,2}):(\d{2})(?::\d{2})?(?![\p{N}:])/gu;
/** `ENG-12`, `COVID-19`, `sprint-4`: letters, a hyphen, digits. A word is looked at from its start alone, or `a_a_a_…` takes minutes. */
const KEY = /(?=\p{L})(?<![\p{L}\p{N}]_*)\p{L}[\p{L}\p{N}_]*-\d+(?:\.\d+)*/gu;
/** `v2.1`, `Q3`, `ISO27001`: a word that holds a digit. */
const MIXED = /(?<![\p{L}\p{N}])(?=\p{L}*\d)(?=\d*\p{L})[\p{L}\p{N}]+(?:\.\d+)*/gu;
/** `12th`, and a Bulgarian year written `2026г.` */
const ORDINAL = /(?<![\p{L}\p{N}])(\d+)(?:st|nd|rd|th|г)(?![\p{L}\p{N}])/giu;
/** Day and month, or a decimal: only the facts can tell. */
const DAY_OR_DECIMAL = /(?<![\p{L}\p{N}]|\d[.,])(\d{1,2})\.(\d{1,2})(?!\d|[.,]\d)/gu;
const NUMBER = /\d{1,3}(?: \d{3})+(?:[.,]\d+)?(?!\d)|\d+(?:[.,']\d+)*/g;

/** One way to write a number: no leading zeros, no zeros after the last decimal. */
export function plain(whole: string, decimals = ''): string {
    const w = whole.replace(/^0+(?=\d)/, '');
    const d = decimals.replace(/0+$/, '');
    return d ? `${w}.${d}` : w;
}

/** What a figure may mean: `1,234` is a thousand and more in English, and 1.234 in Bulgarian. */
export function numbersOf(token: string): string[] {
    const t = token.replaceAll(' ', '');
    const marks = [...t.matchAll(/[.,']/g)].map((m) => m[0]);
    if (marks.length === 0) return [plain(t)];
    const groups = t.split(/[.,']/);
    const inThousands = (parts: readonly string[]): boolean => parts[0]!.length <= 3 && parts[0] !== '0' && parts.slice(1).every((p) => p.length === 3);
    const kinds = new Set(marks);
    const readings: string[] = [];
    if (kinds.size === 1 && inThousands(groups)) readings.push(plain(groups.join('')));
    const last = marks.at(-1)!;
    if (last !== "'" && marks.filter((m) => m === last).length === 1 && kinds.size <= 2 && (marks.length === 1 || inThousands(groups.slice(0, -1)))) {
        readings.push(plain(groups.slice(0, -1).join(''), groups.at(-1)));
    }
    return readings;
}

const isDay = ({ month, day }: Day): boolean => month >= 1 && month <= 12 && (day === undefined || (day >= 1 && day <= 31));

/**
 * Everything a text says that can be looked up. Each find is taken out of the
 * text before the next is looked for, so the 12 of `ENG-12` or of `2026-12-05`
 * is never a number of its own, on either side.
 */
export function saidIn(text: string): Said[] {
    const said: Said[] = [];
    let rest = text;
    /** `found` says what a match is, or null to leave it for a later reader. */
    const take = (re: RegExp, found: (m: RegExpMatchArray) => Found[] | null): void => {
        rest = rest.replace(re, (...args) => {
            const groups = args.slice(0, args.findIndex((a, i) => i > 0 && typeof a === 'number')) as unknown as RegExpMatchArray;
            const items = found(groups);
            if (items === null) return groups[0]!;
            said.push(...items.map((item) => ({ ...item, as: groups[0]! })));
            return ' | ';
        });
    };
    const day = (d: Day): Found => ({ fault: 'DATE_NOT_IN_FACTS', days: [d] });
    const days = (list: readonly Day[]): Found[] | null => (list.every(isDay) ? list.map(day) : null);
    const withDays = (month: number | null, dayTexts: readonly (string | undefined)[], year: string | undefined): Found[] | null =>
        month === null ? null : days(dayTexts.flatMap((d) => (d ? [{ month, day: Number(d), ...(year ? { year: Number(year) } : {}) }] : [])));
    const word = (fault: Said['fault']) => (m: RegExpMatchArray): Found[] => [{ fault, word: m[0]!.toLowerCase() }];

    take(ISO, ([, y, m, d, time]) => {
        const found = days([{ year: Number(y), month: Number(m), ...(d ? { day: Number(d) } : {}) }]);
        return found && time ? [...found, { fault: 'DATE_NOT_IN_FACTS', word: time }] : found;
    });
    take(DAY_FIRST, ([, d, , m, y]) => days([{ year: Number(y!.length === 2 ? `20${y}` : y), month: Number(m), day: Number(d) }]));
    take(DAY_MONTH, ([, from, d, m, y]) => withDays(monthOf(m!), [from, d], y));
    take(MONTH_DAY, ([, m, d, to, y]) => (/^\p{Script=Latin}/u.test(m!) ? withDays(monthOf(m!), [d, to], y) : null));
    take(MONTH_YEAR, ([, m, y]) => {
        const month = monthOf(m!);
        return month === null ? null : [day({ month, year: Number(y) })];
    });
    take(MONTH_ALONE, ([, m]) => {
        const month = ALSO_A_WORD.has(m!.toLowerCase()) ? null : monthOf(m!);
        return month === null ? null : [day({ month })];
    });
    take(WEEKDAY, ([name]) => [{ fault: 'DATE_NOT_IN_FACTS', weekday: WEEKDAYS.findIndex((w) => w.test(name!)) }]);
    take(DAY_WORD, word('DATE_NOT_IN_FACTS'));
    take(TIME, ([, h, m]) => [{ fault: 'DATE_NOT_IN_FACTS', word: `${h!.padStart(2, '0')}:${m}` }]);
    take(KEY, word('KEY_NOT_IN_FACTS'));
    take(ORDINAL, ([, n]) => [{ fault: 'NUMBER_NOT_IN_FACTS', numbers: [plain(n!)] }]);
    take(MIXED, word('KEY_NOT_IN_FACTS'));
    take(DAY_OR_DECIMAL, ([token, a, b]) => {
        const asDay = { day: Number(a), month: Number(b) };
        return [{ fault: 'NUMBER_NOT_IN_FACTS', numbers: numbersOf(token!), ...(isDay(asDay) ? { days: [asDay] } : {}) }];
    });
    take(NUMBER, ([token]) => {
        const numbers = numbersOf(token!);
        // Neither a figure nor a date: a version, a list with no spaces. The same characters, then.
        return [{ fault: 'NUMBER_NOT_IN_FACTS', numbers, ...(numbers.length === 0 ? { word: token! } : {}) }];
    });
    take(NUMBER_WORD, ([, first, second]) => {
        const a = NUMBER_OF.get(first!.toLowerCase())!;
        if (!second) return [{ fault: 'NUMBER_NOT_IN_FACTS', numbers: [String(a)] }];
        const b = NUMBER_OF.get(second.toLowerCase());
        // "Twenty-five" is one number, "two three" is two, and "two one-day visits" says two.
        const together = (a >= 20 && a < 100 && (b ?? 1) < 10) || (a >= 100 && (b ?? 1) < 100);
        const all = together ? [a + (b ?? 1)] : b === undefined ? [a] : [a, b];
        return all.map((n) => ({ fault: 'NUMBER_NOT_IN_FACTS', numbers: [String(n)] }));
    });
    take(SAME_WORD, word('NUMBER_NOT_IN_FACTS'));
    return said;
}

/** One form for the spaces, dashes and apostrophes that look alike. */
export const normal = (text: string): string => text.normalize('NFKC').replace(/[\u2010-\u2015\u2212]/g, '-').replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ');

/** What a set of texts gives a claim to stand on. */
export class Grounds {
    protected readonly days: Day[] = [];
    protected readonly numbers = new Set<string>();
    private readonly words = new Set<string>();
    private readonly weekdays = new Set<number>();
    private text = '';

    /** Text by text, so that the end of one and the start of the next never read as one date. */
    constructor(texts: Iterable<string>) {
        for (const given of texts) {
            const value = normal(given);
            this.text += `\n${value.toLowerCase()}\n`;
            for (const item of saidIn(value)) {
                // "5.12" in a text is a number and no day: nobody said that it is one.
                if (!item.numbers) for (const d of item.days ?? []) this.addDay(d);
                for (const n of item.numbers ?? []) this.numbers.add(n);
                if (item.word) this.words.add(item.word);
                if (item.weekday !== undefined) this.weekdays.add(item.weekday);
            }
        }
    }

    protected addDay(d: Day): void {
        this.days.push(d);
        // The year of a date may be said alone ("in 2026"). Its day and its month are no figures.
        if (d.year !== undefined) this.numbers.add(String(d.year));
        if (d.year !== undefined && d.day !== undefined) this.weekdays.add(new Date(Date.UTC(d.year, d.month - 1, d.day)).getUTCDay());
    }

    hold(item: Said): boolean {
        const day = (item.days ?? []).some((c) =>
            this.days.some((f) => f.month === c.month && (c.day === undefined || f.day === c.day) && (c.year === undefined || f.year === c.year)));
        return day
            || (item.numbers ?? []).some((n) => this.numbers.has(n))
            || (item.word !== undefined && this.words.has(item.word))
            || (item.weekday !== undefined && this.weekdays.has(item.weekday));
    }

    /** A name with a dot in it (`Next.js`, `example.com`), as a text writes it. */
    names(word: string): boolean {
        return new RegExp(`${START}${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${END}`, 'u').test(this.text);
    }
}
