/**
 * COUNTING ONE LINE (Infleqt Audit 7b): what may be typed as a number, how a line's
 * parts and rounds say whether it is counted, and what a place's record may hold.
 *
 *   - A line has PARTS: 40 on the shelf and 60 in the back make 100.
 *   - A later ROUND replaces the earlier ones, which stay readable.
 *   - A correction names the part it corrects; the part it replaced no longer counts.
 *
 * Pure. The page and the server ask it alike.
 */
import { fromMillionths } from '@/lib/audit-datasets/kinds';

// ─── A number as it is typed ───

export const TYPED_MAX = 60;

export type QuantityRefusal = 'EMPTY' | 'NOT_A_QUANTITY' | 'TOO_MANY_DECIMALS' | 'TOO_LARGE' | 'MEANS_THOUSANDS';
export type QuantityResult =
    | {
          ok: true;
          /** Decimal text with a point. */
          value: string;
          /** It was worked out: `12*48+6`. */
          isSum: boolean;
          /** `12,500` was read as twelve and a half. A page shows what was understood. */
          couldBeThousands: boolean;
      }
    | { ok: false; reason: QuantityRefusal };

/** 10^15 in millionths, as for an imported quantity. */
const TOO_LARGE = BigInt(10) ** BigInt(21);
const NUMBER = /^(\d{1,15})(?:[.,](\d{1,6}))?$/;

/**
 * Digits, one decimal mark (`1,5` is `1.5`), `*` and `+`, and nothing else. A mark
 * is never a thousands sign here: a scale shows `1,234` kg. Only `1,000`, which
 * nobody types for one, is refused.
 */
export function readQuantity(typed: string): QuantityResult {
    const refuse = (reason: QuantityRefusal): QuantityResult => ({ ok: false, reason });
    const text = typed.replace(/\s*([*+])\s*/g, '$1').trim();
    if (text === '') return refuse('EMPTY');
    if (text.length > TYPED_MAX) return refuse('NOT_A_QUANTITY');
    let couldBeThousands = false;
    let sum = BigInt(0);
    // A product of three numbers has up to 18 decimals. Each is brought to those of the longest one, so nothing is
    // rounded on the way.
    const products = text.split('+').map((product) => product.split('*'));
    const longest = Math.max(...products.map((numbers) => numbers.length));
    const MILLION = BigInt(1_000_000);
    for (const numbers of products) {
        let product = BigInt(1);
        for (const number of numbers) {
            const read = NUMBER.exec(number);
            if (!read) return refuse('NOT_A_QUANTITY');
            const [, whole, decimals = ''] = read as unknown as [string, string, string?];
            if (decimals.length === 3 && /^[1-9]\d{0,2}$/.test(whole)) {
                if (decimals === '000') return refuse('MEANS_THOUSANDS');
                couldBeThousands = true;
            }
            product *= BigInt(whole + decimals.padEnd(6, '0'));
        }
        sum += product * MILLION ** BigInt(longest - numbers.length);
    }
    const scale = MILLION ** BigInt(longest - 1);
    if (sum % scale !== BigInt(0)) return refuse('TOO_MANY_DECIMALS');
    const millionths = sum / scale;
    if (millionths >= TOO_LARGE) return refuse('TOO_LARGE');
    return { ok: true, value: fromMillionths(millionths), isSum: /[*+]/.test(text), couldBeThousands };
}

/** Whether two units are one, as the lists compare them (`UNIT_KEY`): `Бр.` and `бр`. */
const unitKey = (unit: string | null) => (unit ?? '').toLowerCase().replace(/[. \u00a0]/g, '');
export const isSameUnit = (one: string | null, other: string | null) => unitKey(one) === unitKey(other);

// ─── The parts of a line ───

export const ENTRY_KINDS = ['COUNTED', 'CHECKED_OTHERWISE', 'NOT_COUNTED', 'ASKED_AGAIN', 'WITHDRAWN'] as const;
export type EntryKind = (typeof ENTRY_KINDS)[number];

export const REMARK_CODES = ['TYPING_MISTAKE', 'COUNTED_AGAIN', 'NO_ACCESS', 'CONFIRMED_BY_HOLDER', 'SHIPPING_DOCUMENTS', 'LATER_SALE', 'OTHER'] as const;
export type RemarkCode = (typeof REMARK_CODES)[number];

/** On one line, corrections and rounds included. */
export const ENTRIES_PER_LINE = 100;
export const COUNT_NOTE_MAX = 500;
export const SPOT_MAX = 60;

export const hasQuantity = (kind: EntryKind) => kind === 'COUNTED' || kind === 'CHECKED_OTHERWISE';

/** The codes an entry may name, and whether it has to name one. `OTHER` always asks for a note. */
export function remarksOf(kind: EntryKind, isCorrection: boolean): { codes: readonly RemarkCode[]; needed: boolean } {
    switch (kind) {
        case 'COUNTED':
            return isCorrection ? { codes: ['TYPING_MISTAKE', 'COUNTED_AGAIN', 'OTHER'], needed: true } : { codes: [], needed: false };
        case 'CHECKED_OTHERWISE':
            return { codes: ['CONFIRMED_BY_HOLDER', 'SHIPPING_DOCUMENTS', 'LATER_SALE', 'OTHER'], needed: true };
        case 'NOT_COUNTED':
            return { codes: ['NO_ACCESS', 'OTHER'], needed: true };
        case 'ASKED_AGAIN':
            return { codes: [], needed: false };
        case 'WITHDRAWN':
            return { codes: ['TYPING_MISTAKE', 'OTHER'], needed: false };
    }
}

export interface CountEntry {
    id: string;
    round: number;
    kind: EntryKind;
    replacesEntryId: string | null;
}

/** `TO_COUNT` also when it was asked for again and nobody has counted it since. */
export type LineState = 'TO_COUNT' | 'COUNTED' | 'NOT_COUNTED' | 'WITHDRAWN';

export interface LineStanding<T extends CountEntry> {
    state: LineState;
    /** The round open now; 1 before anything was recorded. */
    round: number;
    /** Of the last round, without what a correction replaced. */
    live: T[];
    /** Those of them that make its quantity. */
    parts: T[];
    /** Somebody asked for another count and it has none yet. */
    askedAgain: boolean;
}

/** What a line's entries say, in whatever order they come. */
export function standingOf<T extends CountEntry>(entries: readonly T[]): LineStanding<T> {
    const round = entries.reduce((last, entry) => Math.max(last, entry.round), 1);
    const replaced = new Set(entries.map(({ replacesEntryId }) => replacesEntryId));
    const live = entries.filter((entry) => entry.round === round && !replaced.has(entry.id));
    const parts = live.filter(({ kind }) => hasQuantity(kind));
    const has = (kind: EntryKind) => live.some((entry) => entry.kind === kind);
    const state = has('WITHDRAWN') ? 'WITHDRAWN' : parts.length > 0 ? 'COUNTED' : has('NOT_COUNTED') ? 'NOT_COUNTED' : 'TO_COUNT';
    return { state, round, live, parts, askedAgain: state === 'TO_COUNT' && has('ASKED_AGAIN') };
}

// ─── A place ───

export const COUNT_MOMENTS = ['START_OF_DAY', 'END_OF_DAY'] as const;
export type CountMoment = (typeof COUNT_MOMENTS)[number];

export const PLACE_TEXT_MAX = 100;
export const PLACE_NAMES_MAX = 300;
export const PLACE_NOTE_MAX = 1_000;
/** Records of the places of one count, their corrections included. */
export const PLACE_RECORDS_PER_COUNT = 1_000;

/** The day and the moment a number stands for: a later record of its place corrects those before it. */
export function dayOf(
    entry: { countedOn: string; recordedAt: string },
    count: { countMoment: CountMoment },
    placeRecords: ReadonlyArray<{ countedOn: string | null; countMoment: CountMoment | null; recordedAt: string }>,
): { countedOn: string; countMoment: CountMoment; corrected: boolean } {
    const correcting = placeRecords.filter(({ countedOn, recordedAt }) => countedOn !== null && recordedAt >= entry.recordedAt);
    if (correcting.length === 0) return { countedOn: entry.countedOn, countMoment: count.countMoment, corrected: false };
    const last = correcting.reduce((a, b) => (b.recordedAt >= a.recordedAt ? b : a));
    return { countedOn: last.countedOn!, countMoment: last.countMoment!, corrected: true };
}

/** What is asked of each place besides counting it. */
export const MEMO_QUESTIONS = [
    'ORDER_AND_COMMISSION',
    'INSTRUCTIONS_FOLLOWED',
    'MOVEMENT_STOPPED',
    'GOODS_OF_OTHERS_APART',
    'GOODS_KEPT_ELSEWHERE',
    'DAMAGED_GOODS_SEEN',
    'LISTS_SIGNED_ON_THE_SPOT',
    'EVERY_PLACE_OPEN',
] as const;
export type MemoQuestion = (typeof MEMO_QUESTIONS)[number];
export const MEMO_ANSWERS = ['YES', 'NO', 'DOES_NOT_APPLY'] as const;
export type MemoAnswer = (typeof MEMO_ANSWERS)[number];
export const MEMO_NOTE_MAX = 500;

export interface MemoLine {
    question: MemoQuestion;
    answer: MemoAnswer | null;
    note: string | null;
}

/** The memo as it is stored, or null for one that is not of this shape. In the questions' own order. */
export function readMemo(stored: string | null): MemoLine[] {
    let answers: Record<string, unknown> = {};
    try {
        const read: unknown = stored === null ? {} : JSON.parse(stored);
        if (typeof read === 'object' && read !== null) answers = read as Record<string, unknown>;
    } catch {
        // Shown as unanswered.
    }
    return MEMO_QUESTIONS.map((question) => {
        const { answer, note } = (answers[question] ?? {}) as { answer?: unknown; note?: unknown };
        return {
            question,
            answer: (MEMO_ANSWERS as readonly unknown[]).includes(answer) ? (answer as MemoAnswer) : null,
            note: typeof note === 'string' && note !== '' ? note : null,
        };
    });
}

/** Null when nothing was answered. */
export function writeMemo(lines: ReadonlyArray<Pick<MemoLine, 'question' | 'answer' | 'note'>>): string | null {
    const given = lines.filter(({ answer, note }) => answer !== null || (note ?? '') !== '');
    return given.length === 0 ? null : JSON.stringify(Object.fromEntries(given.map(({ question, answer, note }) => [question, { answer, note: note || null }])));
}

// ─── Set aside ───

export const SET_ASIDE_CODES = ['WRONG_LIST', 'WRONG_SETTINGS', 'COUNT_CANCELLED', 'OTHER_REASON'] as const;
export type SetAsideCode = (typeof SET_ASIDE_CODES)[number];
export const REASON_MAX = 1_000;
