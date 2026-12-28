/**
 * HOW A TEST COUNT IS DRAWN FROM A STOCK LIST (Infleqt Audit 7b): how large, by
 * which method, and what is left out. The draw itself is one statement
 * (`AuditInventoryReadRepository.drawByValue`, `drawAtRandom`).
 *
 * By VALUE, version 1. The interval `J` is the tolerable misstatement divided by
 * the factor for no errors, or the population divided by the number typed; both
 * cut down to the cent. Each unit worth `J` or more is taken for certain. With a
 * number typed that is repeated over the rest, for the numbers left, until none is
 * taken. A start `S` from 0.01 to `J`, and the hits `S`, `S+J`, `S+2J` … draw the
 * unit whose running total, in the order of the client's file, first reaches each.
 * So every unit's chance is in proportion to its value, none is hit twice, and
 * the number drawn can be one more or less than expected.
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
export const DRAW_METHOD_VERSION = 1;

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

/** About how many lines an interval gives, for a page to show before the draw. */
export function aboutHowMany(total: string, interval: string): number {
    const [of, by] = [toMillionths(total), toMillionths(interval)];
    return of <= ZERO ? 0 : Number((of + by - ONE) / by);
}

/**
 * Whether so few lines are asked for that, with no error found in any, the books
 * could still be wrong by more than the misstatement. Null: there is nothing to ask of.
 */
export function isTooFewFor(total: string, asked: number, tolerable: string, certainty: Certainty): boolean | null {
    if (toMillionths(total) <= ZERO || asked < 1) return null;
    const [interval, amount] = [toMillionths(intervalFromNumber(total, asked)), toMillionths(tolerable)];
    return interval * hundredths(FACTOR_FOR_NO_ERRORS[certainty]) > amount * BigInt(100);
}
