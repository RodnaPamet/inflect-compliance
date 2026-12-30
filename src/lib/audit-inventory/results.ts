/**
 * WHAT A TEST COUNT FOUND (Infleqt Audit 7b-2): the difference of each line from the
 * book, what it says of everything the lines were drawn from, and how that stands to
 * the largest error the audit can live with.
 *
 *   - One sign everywhere: a correction to the books. Minus is a shortage, or books
 *     that are too high.
 *   - What the auditor explained of a difference is no error. Each figure is given
 *     before and after that.
 *   - A line taken for certain stands for itself. A drawn one stands for a whole step
 *     of the draw, in the proportion it was wrong, and for two when the hits of two
 *     steps fell on it: in the upper limit it is then two errors. At random the errors
 *     found are carried to the whole by value.
 *   - Too high and too low are never set against each other when the sample is judged.
 *   - Nothing is said of the whole while a line it needs has no answer, or was counted
 *     at a moment that is not the list's.
 *   - Whole numbers all the way: multiplied first, divided last, rounded once to 6
 *     places, half away from zero.
 *
 * Pure. The program works this out and concludes nothing; the auditor does.
 */
import { dayBefore, fromMillionths, toMillionths } from '@/lib/audit-datasets/kinds';
import { dayOf, standingOf, type CountEntry, type CountMoment, type LineState } from './count';
import { restNotDrawnFrom, type Certainty, type CountMethod, type DrawRound } from './draw';
import { ERRORS_JUDGED_MAX, FACTORS } from './factors';

/**
 * The version of the rules below that the figures of a count are worked out by. A conclusion
 * keeps the one it was given under, and says so when it is not this one. Version 2 came with
 * the draws in which a line can have two hits, and is theirs alone: the figures of every other
 * count are what they were. A release that knows nothing of a second hit gives 1 to those too.
 */
export const rulesVersionOf = ({ method, methodVersion }: { method: string; methodVersion: number }): number => (method === 'VALUE' && methodVersion >= 2 ? 2 : 1);

const ZERO = BigInt(0);
const TWO = BigInt(2);
const HUNDRED = BigInt(100);
const sizeOf = (amount: bigint) => (amount < ZERO ? -amount : amount);
const sumOf = (amounts: readonly bigint[]) => amounts.reduce((sum, amount) => sum + amount, ZERO);
/** A fraction of whole numbers, rounded once, half away from zero. `by` is above zero. */
function rounded(of: bigint, by: bigint): bigint {
    const size = (sizeOf(of) * TWO + by) / (by * TWO);
    return of < ZERO ? -size : size;
}

// ─── What the auditor decides of a difference ───

export const DECISION_CODES = ['ERROR', 'GOODS_IN_TRANSIT', 'MOVED_DURING_COUNT', 'UNIT_DIFFERENCE', 'CORRECTED_AFTER_COUNT', 'OTHER'] as const;
export type DecisionCode = (typeof DECISION_CODES)[number];
/**
 * Those that can be chosen. `CORRECTED_AFTER_COUNT` is for a list that already holds
 * what the client corrected after a count of an earlier day, and such a count cannot be
 * compared yet (7e). A correction the client makes because of this count is still an
 * error: a drawn line stands for others that nobody looked at.
 */
export const DECISION_CODES_OFFERED = ['ERROR', 'GOODS_IN_TRANSIT', 'MOVED_DURING_COUNT', 'UNIT_DIFFERENCE', 'OTHER'] as const satisfies readonly DecisionCode[];
export const DECISION_NOTE_MAX = 1_000;
export const DECISIONS_PER_LINE = 50;
export const CONCLUSION_MAX = 4_000;
/** Conclusions and reviews of one count. */
export const SIGN_OFFS_PER_COUNT = 100;
/** Those taken off again included. */
export const ATTACHMENTS_PER_COUNT = 200;

// ─── One line ───

export interface CountedEntry extends CountEntry {
    /** Decimal text, as every quantity here. */
    quantity: string | null;
    notClients: string;
    damaged: string;
    countedOn: string;
    cameIn: string;
    wentOut: string;
    recordedAt: string;
}

export interface BookLine {
    basis: 'CERTAIN' | 'DRAWN' | 'PICKED' | 'FLOOR';
    /** How many hits of a draw by value fell on it: 2 when the next step's did too, else 1. */
    hits: 1 | 2;
    bookQuantity: string | null;
    bookValue: string | null;
    inList: 'YES' | 'OTHER_PLACE' | 'NO' | 'NO_LIST';
}

/** Why a line has no difference, the first that is so. */
export type NotCompared =
    | 'TO_COUNT'
    | 'WITHDRAWN'
    | 'NO_LIST'
    /** The list does not have it there. */
    | 'NOT_IN_LIST'
    /** The list has no one quantity for it, or it was counted in another unit. */
    | 'NO_BOOK_QUANTITY'
    /** It was counted at a moment that is not the end of the list's day, or goods moved. */
    | 'COUNT_NEEDS_COMPARISON';

export interface LineResult {
    state: LineState;
    /** Of the client's goods; 0 when it could not be counted. Null: no answer yet, or withdrawn. */
    counted: string | null;
    /** What was found there that is not the client's, and is no part of `counted`. */
    notClients: string;
    /** Of the client's, damaged or expired. It changes no difference. */
    damaged: string;
    why: NotCompared | null;
    /** Counted less the book. Null exactly when there is a `why`. */
    difference: string | null;
    /** In the list's currency. Null also when the book has no quantity above zero or no whole value. */
    differenceValue: string | null;
    /** Whether the last decision still speaks of this difference; one that does not explains nothing. */
    decision: null | 'STANDS' | 'OUT_OF_DATE';
    /** What is left of the difference after what was explained. */
    error: string | null;
    errorValue: string | null;
    /** A part of what counts was not counted but checked another way. */
    checkedOtherwise: boolean;
    /** An earlier number of it, which no longer counts, said something else. */
    saidOtherwise: boolean;
}

/** Of the client's goods, in the parts that count. */
export const countedOf = (parts: ReadonlyArray<Pick<CountedEntry, 'quantity' | 'notClients'>>) =>
    fromMillionths(sumOf(parts.map(({ quantity, notClients }) => toMillionths(quantity ?? '0') - toMillionths(notClients))));

/** Whether a number of a counted line that was corrected, or replaced by another count, was another one. */
function saidOtherwise(entries: readonly CountedEntry[], counted: string, round: number): boolean {
    const correctedBy = new Map(entries.flatMap((entry) => (entry.replacesEntryId === null ? [] : [[entry.replacesEntryId, entry]])));
    const net = (entry: CountedEntry) => (entry.quantity === null ? null : countedOf([entry]));
    const wasCorrected = entries.some((entry) => entry.quantity !== null && correctedBy.has(entry.id) && net(correctedBy.get(entry.id)!) !== net(entry));
    const rounds = Map.groupBy(entries.filter((entry) => entry.round < round && entry.quantity !== null && !correctedBy.has(entry.id)), (entry) => entry.round);
    return wasCorrected || [...rounds.values()].some((parts) => countedOf(parts) !== counted);
}

/** The part of the book's value that goes with a part of its quantity. */
function worthOf(line: BookLine, quantity: bigint): bigint | null {
    const pieces = line.bookQuantity === null ? ZERO : toMillionths(line.bookQuantity);
    const worth = line.bookValue === null ? null : toMillionths(line.bookValue);
    return pieces <= ZERO || worth === null ? null : rounded(worth * quantity, pieces);
}

export function judgeLine(
    line: BookLine,
    entries: readonly CountedEntry[],
    count: { countMoment: CountMoment; listDay: string | null },
    /** Of the line's own place. */
    placeRecords: ReadonlyArray<{ countedOn: string | null; countMoment: CountMoment | null; recordedAt: string }>,
    decision: { about: string; explained: string } | null,
): LineResult {
    const { state, parts, round } = standingOf(entries);
    const total = (field: 'notClients' | 'damaged') => fromMillionths(sumOf(parts.map((part) => toMillionths(part[field]))));
    const counted = state === 'COUNTED' ? countedOf(parts) : state === 'NOT_COUNTED' ? '0' : null;
    const isAtTheLists = (part: CountedEntry) => {
        const { countedOn, countMoment } = dayOf(part, count, placeRecords);
        return toMillionths(part.cameIn) === ZERO && toMillionths(part.wentOut) === ZERO && (countMoment === 'END_OF_DAY' ? countedOn : dayBefore(countedOn)) === count.listDay;
    };
    const why: NotCompared | null =
        state === 'TO_COUNT' || state === 'WITHDRAWN'
            ? state
            : line.inList === 'NO_LIST'
              ? 'NO_LIST'
              : line.inList !== 'YES'
                ? 'NOT_IN_LIST'
                : line.bookQuantity === null
                  ? 'NO_BOOK_QUANTITY'
                  : parts.every(isAtTheLists)
                    ? null
                    : 'COUNT_NEEDS_COMPARISON';
    const said = {
        state,
        counted,
        notClients: total('notClients'),
        damaged: total('damaged'),
        why,
        checkedOtherwise: parts.some(({ kind }) => kind === 'CHECKED_OTHERWISE'),
        saidOtherwise: state === 'COUNTED' && saidOtherwise(entries, counted!, round),
    };
    if (why !== null) return { ...said, difference: null, differenceValue: null, decision: decision && 'OUT_OF_DATE', error: null, errorValue: null };

    const difference = toMillionths(counted!) - toMillionths(line.bookQuantity!);
    // Goods nobody saw are a whole error, whatever was decided while there was a number for them.
    const stands = decision !== null && state === 'COUNTED' && toMillionths(decision.about) === difference;
    const error = stands ? difference - toMillionths(decision.explained) : difference;
    const inMoney = (quantity: bigint) => {
        const worth = worthOf(line, quantity);
        return worth === null ? null : fromMillionths(worth);
    };
    return {
        ...said,
        difference: fromMillionths(difference),
        differenceValue: inMoney(difference),
        decision: decision && (stands ? 'STANDS' : 'OUT_OF_DATE'),
        error: fromMillionths(error),
        errorValue: inMoney(error),
    };
}

// ─── The whole ───

/** How the sample stands to the tolerable misstatement; the first that is so. By value only. */
export type Verdict =
    /** The projected error alone, too high or too low, is above it. */
    | 'PROJECTED_ABOVE'
    | 'TOO_MANY_ERRORS'
    /** The books could be too high by more. */
    | 'NOT_ENOUGH'
    /** At the chosen certainty they are not. */
    | 'ENOUGH';

/** Amounts in the list's currency. Minus: the books are too high. */
export interface ProjectedFigures {
    /** The errors themselves of what was taken for certain. 0 at random, where nothing is. */
    certain: string;
    /** What the drawn lines say of the rest. */
    drawn: string;
    /** The projected misstatement: the two together, and also its two directions together. */
    total: string;
    tooHigh: string;
    tooLow: string;
    /** Lines with an error, whichever way. */
    errors: number;
    /** How much too high the books could be, above zero, and what it is made of. By value only; null with too many errors. */
    limit: null | {
        amount: string;
        /** The step of the draw times the factor for no errors. */
        noErrors: string;
        /** What the errors found in the drawn lines add. */
        forErrors: string;
        certain: string;
        /** The whole value of what was not drawn from: nothing was looked at there. */
        notDrawnFrom: string;
    };
    verdict: Verdict | null;
}

export type NoProjection =
    /** Every line was typed or picked by hand. */
    | 'NO_LIST'
    | 'LINES_TO_COUNT'
    | 'COUNT_NEEDS_COMPARISON'
    /** At random: an item of the list has no value, so nothing can be carried to the whole by value. */
    | 'VALUE_MISSING'
    /** At random: the lines drawn, or the list, are worth nothing or less. */
    | 'NOTHING_OF_VALUE';

export interface Projection {
    why: NoProjection | null;
    /** The lines that were taken for certain or drawn; those added by hand say nothing of the rest. */
    lines: {
        all: number;
        toCount: number;
        notComparable: number;
        notCounted: number;
        /** What makes a shortage go without a decision, so it is said beside the figures. */
        checkedOtherwise: number;
        saidOtherwise: number;
    };
    /** What was neither taken nor drawn from, because the largest items used up the lines asked for. */
    notDrawnFrom: { units: number; value: string } | null;
    /** Null exactly when there is a `why`. */
    before: ProjectedFigures | null;
    /** After what the auditor explained. */
    after: ProjectedFigures | null;
}

export interface DrawToProject {
    method: CountMethod;
    certainty: Certainty | null;
    tolerable: string | null;
    interval: string | null;
    startAt: string | null;
    populationUnits: number;
    populationValue: string | null;
    rounds: readonly DrawRound[];
}

/** One line of the sample with the error it is taken to have, in whole millionths. */
interface Wrong {
    basis: BookLine['basis'];
    hits: BookLine['hits'];
    pieces: bigint;
    /** Null: the list has none for it. */
    worth: bigint | null;
    error: bigint;
}

const hundredths = (factor: string) => BigInt(factor.replace('.', ''));

/** What one line of a draw by value says of the whole. */
const standsFor = ({ basis, hits, pieces, worth, error }: Wrong, step: bigint) => rounded((basis === 'CERTAIN' ? worth! : step * BigInt(hits)) * error, pieces);

/** The same for a page, after what was explained. Null for every other line, and at random, where the lines say it together. */
export function projectedOf(draw: Pick<DrawToProject, 'method' | 'interval'> | null, line: BookLine, result: Pick<LineResult, 'error'>): string | null {
    if (draw?.method !== 'VALUE' || result.error === null || (line.basis !== 'CERTAIN' && line.basis !== 'DRAWN')) return null;
    return fromMillionths(standsFor({ basis: line.basis, hits: line.hits, pieces: toMillionths(line.bookQuantity!), worth: toMillionths(line.bookValue!), error: toMillionths(result.error) }, toMillionths(draw.interval!)));
}

function byValue(draw: DrawToProject, lines: readonly Wrong[], notDrawnFrom: Projection['notDrawnFrom']): ProjectedFigures {
    const step = toMillionths(draw.interval!);
    const certain = lines.filter(({ basis }) => basis === 'CERTAIN').map((line) => standsFor(line, step));
    const drawn = lines.filter(({ basis }) => basis === 'DRAWN');
    const carried = drawn.map((line) => standsFor(line, step));
    const both = [...certain, ...carried];
    const [tooHigh, tooLow] = [sumOf(both.filter((amount) => amount < ZERO)), sumOf(both.filter((amount) => amount > ZERO))];

    // An error for each hit. The largest share first: the factors grow by less with each error, so this order gives the most.
    const high = drawn.filter(({ error }) => error < ZERO).flatMap((line) => Array.from({ length: line.hits }, () => line)).sort((a, b) => {
        const [one, other] = [a.error * b.pieces, b.error * a.pieces];
        return one < other ? -1 : one > other ? 1 : 0;
    });
    const factors = FACTORS[draw.certainty!].map(hundredths);
    const parts = high.length > ERRORS_JUDGED_MAX ? null : {
        noErrors: draw.startAt === null ? ZERO : rounded(step * factors[0]!, HUNDRED),
        forErrors: sumOf(high.map(({ error, pieces }, i) => rounded(step * (factors[i + 1]! - factors[i]!) * -error, HUNDRED * pieces))),
        certain: -sumOf(certain.filter((amount) => amount < ZERO)),
        notDrawnFrom: notDrawnFrom === null ? ZERO : toMillionths(notDrawnFrom.value),
    };
    const limit = parts && sumOf(Object.values(parts));
    const tolerable = toMillionths(draw.tolerable!);
    return {
        certain: fromMillionths(sumOf(certain)),
        drawn: fromMillionths(sumOf(carried)),
        total: fromMillionths(tooHigh + tooLow),
        tooHigh: fromMillionths(tooHigh),
        tooLow: fromMillionths(tooLow),
        errors: lines.filter(({ error }) => error !== ZERO).length,
        limit: parts && {
            amount: fromMillionths(limit!),
            noErrors: fromMillionths(parts.noErrors),
            forErrors: fromMillionths(parts.forErrors),
            certain: fromMillionths(parts.certain),
            notDrawnFrom: fromMillionths(parts.notDrawnFrom),
        },
        verdict: -tooHigh > tolerable || tooLow > tolerable ? 'PROJECTED_ABOVE' : limit === null ? 'TOO_MANY_ERRORS' : limit > tolerable ? 'NOT_ENOUGH' : 'ENOUGH',
    };
}

function atRandom(draw: DrawToProject, lines: readonly Wrong[]): ProjectedFigures {
    const sampled = sumOf(lines.map(({ worth }) => worth!));
    const errors = lines.map(({ worth, error, pieces }) => rounded(worth! * error, pieces));
    const carry = (amounts: readonly bigint[]) => rounded(sumOf(amounts) * toMillionths(draw.populationValue!), sampled);
    // Each direction is rounded once, and the whole is the two together, so what is shown adds up.
    const [tooHigh, tooLow] = [carry(errors.filter((amount) => amount < ZERO)), carry(errors.filter((amount) => amount > ZERO))];
    const total = fromMillionths(tooHigh + tooLow);
    return { certain: '0', drawn: total, total, tooHigh: fromMillionths(tooHigh), tooLow: fromMillionths(tooLow), errors: lines.filter(({ error }) => error !== ZERO).length, limit: null, verdict: null };
}

/** What the lines say of the whole they were drawn from, or why nothing can be said yet. */
export function projectionOf(draw: DrawToProject | null, all: ReadonlyArray<{ line: BookLine; result: LineResult }>): Projection {
    const sample = all.filter(({ line }) => line.basis === 'CERTAIN' || line.basis === 'DRAWN');
    const comparable = sample.filter(({ result }) => result.difference !== null);
    const lines = {
        all: sample.length,
        toCount: sample.filter(({ result }) => result.state === 'TO_COUNT').length,
        notComparable: sample.filter(({ result }) => result.state !== 'TO_COUNT' && result.difference === null).length,
        notCounted: sample.filter(({ result }) => result.state === 'NOT_COUNTED').length,
        checkedOtherwise: sample.filter(({ result }) => result.checkedOtherwise).length,
        saidOtherwise: sample.filter(({ result }) => result.saidOtherwise).length,
    };
    const notDrawnFrom = draw?.method === 'VALUE' ? restNotDrawnFrom(draw) : null;
    const none = (why: NoProjection): Projection => ({ why, lines, notDrawnFrom, before: null, after: null });
    if (draw === null || sample.length === 0) return none('NO_LIST');
    if (lines.toCount > 0) return none('LINES_TO_COUNT');
    // None is left out in silence: what one of them would say is not known.
    if (comparable.length < sample.length) return none('COUNT_NEEDS_COMPARISON');
    const wrong = (of: 'difference' | 'error') =>
        sample.map(({ line, result }): Wrong => ({ basis: line.basis, hits: line.hits, pieces: toMillionths(line.bookQuantity!), worth: line.bookValue === null ? null : toMillionths(line.bookValue), error: toMillionths(result[of]!) }));
    const before = wrong('difference');
    if (draw.method === 'RANDOM') {
        if (draw.populationValue === null || before.some(({ worth }) => worth === null)) return none('VALUE_MISSING');
        if (toMillionths(draw.populationValue) <= ZERO || sumOf(before.map(({ worth }) => worth!)) <= ZERO) return none('NOTHING_OF_VALUE');
        return { why: null, lines, notDrawnFrom, before: atRandom(draw, before), after: atRandom(draw, wrong('error')) };
    }
    return { why: null, lines, notDrawnFrom, before: byValue(draw, before, notDrawnFrom), after: byValue(draw, wrong('error'), notDrawnFrom) };
}

// ─── What was added by hand ───

/** The errors of the lines nobody drew. They are known misstatements, and no part of what the sample says. */
export interface ErrorsByHand {
    /** Lines with an error, after what was explained. */
    errors: number;
    /** Of them, those without an amount. */
    withoutValue: number;
    /** Minus. */
    tooHigh: string;
    tooLow: string;
}

export function errorsByHand(all: ReadonlyArray<{ line: BookLine; result: LineResult }>): ErrorsByHand {
    const wrong = all.filter(({ line, result }) => (line.basis === 'PICKED' || line.basis === 'FLOOR') && result.error !== null && result.error !== '0');
    const amounts = wrong.flatMap(({ result }) => (result.errorValue === null ? [] : [toMillionths(result.errorValue)]));
    return {
        errors: wrong.length,
        withoutValue: wrong.length - amounts.length,
        tooHigh: fromMillionths(sumOf(amounts.filter((amount) => amount < ZERO))),
        tooLow: fromMillionths(sumOf(amounts.filter((amount) => amount > ZERO))),
    };
}

// ─── What a conclusion was given on ───

/** Lines that ask for something, whatever they were added for. */
export interface OpenLines {
    toCount: number;
    /** With a difference and no decision that stands. */
    undecided: number;
    notCounted: number;
    needsComparison: number;
    /** Goods that were found, and the list does not have them there. */
    notInList: number;
    /** With goods that were found damaged or expired. */
    damaged: number;
}

/** Kept with a conclusion as they were then: what is recorded later changes the figures on the page, and not these. */
export interface FiguresThen {
    why: NoProjection | null;
    /** After what was explained. Null exactly when there is a `why`. */
    said: Pick<ProjectedFigures, 'total' | 'tooHigh' | 'tooLow' | 'errors' | 'verdict'> & { limit: string | null } | null;
    open: OpenLines;
    /** How many of each record there were. They are only ever added, so what came later is known by its number. */
    records: Records;
}
export interface Records {
    lines: number;
    entries: number;
    places: number;
    decisions: number;
}

export const figuresThen = ({ why, after }: Projection, open: OpenLines, records: Records): FiguresThen => ({
    why,
    said: after && { total: after.total, tooHigh: after.tooHigh, tooLow: after.tooLow, errors: after.errors, limit: after.limit && after.limit.amount, verdict: after.verdict },
    open,
    records,
});
