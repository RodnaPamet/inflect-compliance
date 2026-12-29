/**
 * HOW A TEST COUNT IS DRAWN FROM A STOCK LIST (Infleqt Audit 7b): how large, by
 * which method, and what is left out. The draw itself is one statement
 * (`AuditInventoryReadRepository.drawByValue`, `drawAtRandom`).
 *
 * By VALUE. The interval `J` is the tolerable misstatement divided by the factor for
 * no errors, or the population divided by the number typed; both cut down to the
 * cent. Each unit worth `J` or more is taken for certain. With a number typed that is
 * repeated over the rest, for the numbers left, until none is taken. What is left, in
 * the order of the client's file, is cut into steps of `J`: step 0 is what lies above 0
 * and up to `J` of the running total, step 1 up to `2J`, and so on. Each step has one
 * hit, and a hit draws the unit whose running total first reaches it. One past the end
 * of the list draws nothing. So every cent of value has the same chance.
 *
 *   Version 2: the hit of step `k` lies a new random number of cents into it, from 1 to
 *   `J`. That is the SHA-256 of `seed`, a new line and `k`, read as one whole number:
 *   its remainder after dividing by `J` in cents, and 1. 256 bits leave no unevenness
 *   that could be seen, whatever `J` is. A unit can hold the last hit of one step and
 *   the first of the next, never more. It is one line, and it stands for both hits.
 *
 *   Version 1, of the counts drawn before it: the same number of cents in every step,
 *   the start. None is hit twice, and a list that repeats in the rhythm of `J` can give
 *   the same kind of item each time.
 *
 * At RANDOM, version 1. The units in the order of the SHA-256 of
 * `seed`, a new line, the code, a new line and the place; the first so many.
 *
 * Pure.
 */
import { fromMillionths, toMillionths } from '@/lib/audit-datasets/kinds';

export const DRAW_METHODS = ['VALUE', 'RANDOM'] as const;
export type DrawMethod = (typeof DRAW_METHODS)[number];
/** A count without a list draws nothing: each line is typed. */
export const COUNT_METHODS = [...DRAW_METHODS, 'NO_LIST'] as const;
export type CountMethod = (typeof COUNT_METHODS)[number];
/** Of a count drawn now. */
export const DRAW_METHOD_VERSION: Readonly<Record<CountMethod, number>> = { VALUE: 2, RANDOM: 1, NO_LIST: 1 };

/** The largest number of lines a person may ask for, and the most a count holds however it came to them. */
export const SAMPLE_ASKED_MAX = 500;
export const COUNT_LINES_MAX = 1_000;
/** Those set aside included. */
export const COUNTS_PER_AUDIT = 50;
export const DRAWS_AN_HOUR = 30;
export const DRAW_TIMEOUT_MS = 30_000;
export const COUNT_PLACES_CHOSEN_MAX = 200;

/** How sure to be, in percent, and the factor for no errors found: Poisson, rounded up to 2 places. */
export const CERTAINTIES = [95, 90, 80] as const;
export type Certainty = (typeof CERTAINTIES)[number];
export const FACTOR_FOR_NO_ERRORS: Readonly<Record<Certainty, string>> = { 95: '3.00', 90: '2.31', 80: '1.61' };

/** Why a unit of the list cannot be drawn, in the order they are asked. At random only the first two are. */
export const LEFT_OUT_REASONS = ['SEVERAL_UNITS', 'QUANTITY_NOT_POSITIVE', 'NO_VALUE', 'VALUE_NOT_POSITIVE'] as const;
export type LeftOutReason = (typeof LEFT_OUT_REASONS)[number];

export interface LeftOut {
    reason: LeftOutReason;
    units: number;
    /** What is known of their value, decimal text. Null: nothing of it. */
    value: string | null;
}

/** One round of the interval. */
export interface DrawRound {
    /** What was still to be drawn from, decimal text. */
    total: string;
    /** How many lines were still asked for. Null: the interval came from the misstatement. */
    asked: number | null;
    interval: string;
    taken: number;
    takenValue: string;
}

const CENT = BigInt(10_000);
const ZERO = BigInt(0);
const ONE = BigInt(1);
/** Down to the cent, never below one. Of whole millionths above zero. */
const toCentDown = (millionths: bigint) => (millionths < CENT ? CENT : (millionths / CENT) * CENT);
const withCents = (millionths: bigint) => {
    const text = fromMillionths(millionths);
    const [whole, decimals = ''] = text.split('.') as [string, string?];
    return `${whole}.${decimals.padEnd(2, '0')}`;
};
const hundredths = (factor: string) => BigInt(factor.replace('.', ''));

/** The interval a tolerable misstatement gives. */
export function intervalFromMisstatement(tolerable: string, certainty: Certainty): string {
    const amount = toMillionths(tolerable);
    return withCents(toCentDown((amount * BigInt(100)) / hundredths(FACTOR_FOR_NO_ERRORS[certainty])));
}

/** The interval of the first round when so many lines are asked for. */
export function intervalFromNumber(total: string, asked: number): string {
    return withCents(toCentDown(toMillionths(total) / BigInt(asked)));
}

/** How many steps an interval cuts so much value into, which is the most lines it can give. */
export function aboutHowMany(total: string, interval: string): number {
    const [of, by] = [toMillionths(total), toMillionths(interval)];
    return of <= ZERO ? 0 : Number((of + by - ONE) / by);
}

/**
 * How much the books can still be too high by when no error is found in any line of
 * a draw with this interval: the interval times the factor. Of what was drawn from.
 */
export function limitWithNoErrors(interval: string, certainty: Certainty): string {
    const step = toMillionths(interval);
    return fromMillionths((step * hundredths(FACTOR_FOR_NO_ERRORS[certainty])) / BigInt(100));
}

/**
 * Whether so few lines are asked for that they may not be enough for the misstatement
 * when no error is found. False is sure: each later round makes the interval smaller,
 * never larger. True is not, for the same reason; only the draw says. Null: there is
 * nothing to ask of.
 */
export function mayBeTooFewFor(total: string, asked: number, tolerable: string, certainty: Certainty): boolean | null {
    if (toMillionths(total) <= ZERO || asked < 1) return null;
    return toMillionths(limitWithNoErrors(intervalFromNumber(total, asked), certainty)) > toMillionths(tolerable);
}

/** What was neither taken nor drawn from: the largest items used up the lines asked for. Null: nothing. */
export function restNotDrawnFrom(draw: { populationUnits: number; startAt: string | null; rounds: readonly DrawRound[] }): { units: number; value: string } | null {
    const last = draw.rounds.at(-1);
    const units = draw.populationUnits - draw.rounds.reduce((sum, { taken }) => sum + taken, 0);
    if (draw.startAt !== null || last === undefined || units <= 0) return null;
    return { units, value: fromMillionths(toMillionths(last.total) - toMillionths(last.takenValue)) };
}

// ─── Draws of one list ───

/** By what two imports are one list: their rows, or the client's file they came from. */
export interface ListMark {
    contentHash: string;
    /** The file, and the sheet of it. The same file read as another day, or without a column, has other contents. */
    fileKey: string;
}

export const fileKeyOf = (file: { sourceFileSha256: string; sheetName: string | null }) => JSON.stringify([file.sourceFileSha256, file.sheetName]);

/** Every one of these that comes from the same list, also by way of another that has the rows of one and the file of the other. */
export function ofOneList<T>(mark: ListMark, all: readonly T[], markOf: (one: T) => ListMark | null): T[] {
    const [contents, files] = [new Set([mark.contentHash]), new Set([mark.fileKey])];
    const found = new Set<T>();
    for (let before = -1; before < found.size; ) {
        before = found.size;
        for (const one of all) {
            const its = markOf(one);
            if (!its || found.has(one) || !(contents.has(its.contentHash) || files.has(its.fileKey))) continue;
            found.add(one);
            contents.add(its.contentHash);
            files.add(its.fileKey);
        }
    }
    return all.filter((one) => found.has(one));
}
