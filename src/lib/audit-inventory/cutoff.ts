/**
 * CUT-OFF (Infleqt Audit 7e, part 2): was each receipt and issue near the period end
 * booked on the side of it where the goods really moved? The client's file has only the
 * booking day; the auditor reads the day the goods were received or shipped from the
 * paper and types it here.
 *
 *   - A document is a number, a way (in or out) and the day it was booked. The file has
 *     no supplier, so one number can be two documents: the auditor then types only the
 *     part that is on the wrong side.
 *   - Booked after the period end and moved on or before it: the stock was too low by
 *     what is wrong, so `+ wrong`. Booked on or before and moved after: `− wrong`. A
 *     wrong amount carries the booked sign, so an issue's correction is the opposite of
 *     a receipt's.
 *   - Not booked at all and moved on or before: `+ amount` for a receipt, `− amount` for
 *     an issue. Moved after, or on the same side as booked: nothing.
 *   - The last check of a document counts. What has no value is an error of unknown
 *     value, never a zero.
 *   - Net and gross are of one currency, the file's, and never added to another.
 *
 * Pure. Whole millionths, as the rest of the inventory work.
 */
import { fromMillionths, toMillionths } from '@/lib/audit-datasets/kinds';
import { daysBetween, shiftDay } from './ageing';

const ZERO = BigInt(0);

/** Raised when what the figures mean changes; a conclusion keeps the one it was given under. */
export const CUTOFF_FORMULA_VERSION = 1;
/** Days each side of the period end, as proposed (owner decision, 2026-12-30). */
export const CUTOFF_DAYS_PROPOSED = 7;
export const CUTOFF_DAYS_MAX = 31;
/** A side may reach as far as the day of a count, up to this. */
export const CUTOFF_DAYS_TO_COUNT_MAX = 62;
export const CUTOFF_TESTS_PER_AUDIT = 20;
export const CUTOFF_PAGE = 50;
/** Corrections of one document, at most. */
export const CUTOFF_CHECKS_PER_DOCUMENT = 20;
/** Checks of one test, at most: what a page and a conclusion read at once. */
export const CUTOFF_CHECKS_MAX = 5_000;
export const CUTOFF_DOC_NO_MAX = 100;
export const CUTOFF_NOTE_MAX = 2_000;
/** Missing numbers listed at most. */
export const CUTOFF_MISSING_MAX = 100;

export const CUTOFF_FLOWS = ['IN', 'OUT'] as const;
export type CutoffFlow = (typeof CUTOFF_FLOWS)[number];
export const CUTOFF_SIDES = ['BEFORE', 'AFTER'] as const;
export type CutoffSide = (typeof CUTOFF_SIDES)[number];

export const CUTOFF_WARNINGS = [
    /** The file ends before the last day of the window. */
    'DATA_ENDS_EARLIER',
    /** The file has nothing after the period end: what was booked too late is not in it. */
    'NOTHING_AFTER_PERIOD_END',
    /** Some lines of the window have no document number, so they are in no document. */
    'LINES_WITHOUT_NUMBER',
] as const;
export type CutoffWarning = (typeof CUTOFF_WARNINGS)[number];

/** What a check says of a document, worked out. */
export const CUTOFF_OUTCOMES = ['NOT_CHECKED', 'RIGHT_SIDE', 'BOOKED_TOO_LATE', 'BOOKED_TOO_EARLY', 'NOT_BOOKED', 'NOT_BOOKED_MOVED_AFTER', 'NOT_PRODUCED'] as const;
export type CutoffOutcome = (typeof CUTOFF_OUTCOMES)[number];

export const sideOf = (day: string, periodEnd: string): CutoffSide => (day <= periodEnd ? 'BEFORE' : 'AFTER');

/** The window, both days included. */
export function windowOf(periodEnd: string, daysBefore: number, daysAfter: number): { from: string; to: string } {
    return { from: shiftDay(periodEnd, -daysBefore), to: shiftDay(periodEnd, daysAfter) };
}

/** Whether the days asked for are allowed: up to 31 a side, or as far as a count's day up to 62. */
export function windowRefusal(periodEnd: string, daysBefore: number, daysAfter: number, countDay: string | null): 'DAYS_INVALID' | null {
    const reach = countDay === null ? 0 : Math.abs(daysBetween(periodEnd, countDay));
    const allowed = (days: number, toward: boolean) => Number.isInteger(days) && days >= 1 && (days <= CUTOFF_DAYS_MAX || (toward && days <= Math.min(reach, CUTOFF_DAYS_TO_COUNT_MAX)));
    const countBefore = countDay !== null && countDay < periodEnd;
    const countAfter = countDay !== null && countDay > periodEnd;
    return allowed(daysBefore, countBefore) && allowed(daysAfter, countAfter) ? null : 'DAYS_INVALID';
}

// ─── One document ───

/** As the file has it. `bookedValue` carries the file's sign: an issue is below zero. Null: a line of it has no value. */
export interface BookedDocument {
    docNo: string;
    flow: CutoffFlow;
    bookedOn: string;
    lineCount: number;
    bookedValue: string | null;
}

/** What the auditor recorded of one document; the last one counts. */
export interface CutoffCheck {
    docNo: string;
    flow: CutoffFlow;
    /** Null: added from the paper, and in no line of the file. */
    bookedOn: string | null;
    /** Read by the server when it was recorded, never typed. */
    lineCount: number | null;
    bookedValue: string | null;
    /** Without a sign: the part on the wrong side, or for a document nobody booked, its amount. Null: the whole. */
    wrongValue: string | null;
    severalDocuments: boolean;
    movedOn: string | null;
    notProduced: boolean;
}

export interface JudgedCheck {
    outcome: CutoffOutcome;
    /** What the stock at the period end has to be corrected by, with its sign. Null: an error of unknown value. */
    correction: string | null;
    isError: boolean;
}

const abs = (value: bigint) => (value < ZERO ? -value : value);

/** What one check comes to. */
export function judgeCheck(check: CutoffCheck, periodEnd: string): JudgedCheck {
    if (check.notProduced || check.movedOn === null) return { outcome: 'NOT_PRODUCED', correction: '0', isError: false };
    const moved = sideOf(check.movedOn, periodEnd);
    if (check.bookedOn === null) {
        if (moved === 'AFTER') return { outcome: 'NOT_BOOKED_MOVED_AFTER', correction: '0', isError: false };
        if (check.wrongValue === null) return { outcome: 'NOT_BOOKED', correction: null, isError: true };
        const amount = abs(toMillionths(check.wrongValue));
        return { outcome: 'NOT_BOOKED', correction: fromMillionths(check.flow === 'IN' ? amount : -amount), isError: true };
    }
    const booked = sideOf(check.bookedOn, periodEnd);
    if (booked === moved) return { outcome: 'RIGHT_SIDE', correction: '0', isError: false };
    const outcome: CutoffOutcome = booked === 'AFTER' ? 'BOOKED_TOO_LATE' : 'BOOKED_TOO_EARLY';
    // The part that is wrong carries the booked sign; what has no value is not known.
    const signOf = check.flow === 'OUT' ? -BigInt(1) : BigInt(1);
    let wrong: bigint | null;
    if (check.wrongValue !== null) wrong = abs(toMillionths(check.wrongValue)) * signOf;
    else wrong = check.bookedValue === null ? null : toMillionths(check.bookedValue);
    if (wrong === null) return { outcome, correction: null, isError: true };
    return { outcome, correction: fromMillionths(outcome === 'BOOKED_TOO_LATE' ? wrong : -wrong), isError: true };
}

// ─── The whole test ───

/** Of one way and side, frozen when the test is made. */
export interface InScopePart {
    documents: number;
    /** Without a sign. */
    value: string;
    withoutValue: number;
}
export type InScope = Record<CutoffFlow, Record<CutoffSide, InScopePart>>;

export interface CutoffFigures {
    inScope: { documents: number; value: string; withoutValue: number };
    checked: { documents: number; value: string; withoutValue: number };
    notProduced: number;
    notBooked: number;
    errors: number;
    /** Errors of which no value is known. They are in no sum. */
    errorsWithoutValue: number;
    tooLate: number;
    tooEarly: number;
    net: string;
    gross: string;
}

const keyOf = ({ docNo, flow, bookedOn }: Pick<CutoffCheck, 'docNo' | 'flow' | 'bookedOn'>) => `${flow}\u0000${bookedOn ?? ''}\u0000${docNo}`;

/** The last check of each document, in the order given (oldest first). */
export function lastChecks<T extends Pick<CutoffCheck, 'docNo' | 'flow' | 'bookedOn'>>(checks: readonly T[]): T[] {
    const last = new Map<string, T>();
    for (const check of checks) last.set(keyOf(check), check);
    return [...last.values()];
}

/** Everything the test says, worked out on reading. */
export function cutoffFiguresOf(inScope: InScope, checks: readonly CutoffCheck[], periodEnd: string): CutoffFigures {
    const scope = CUTOFF_FLOWS.flatMap((flow) => CUTOFF_SIDES.map((side) => inScope[flow][side]));
    const figures: CutoffFigures = {
        inScope: { documents: scope.reduce((all, part) => all + part.documents, 0), value: fromMillionths(scope.reduce((all, part) => all + toMillionths(part.value), ZERO)), withoutValue: scope.reduce((all, part) => all + part.withoutValue, 0) },
        checked: { documents: 0, value: '0', withoutValue: 0 },
        notProduced: 0,
        notBooked: 0,
        errors: 0,
        errorsWithoutValue: 0,
        tooLate: 0,
        tooEarly: 0,
        net: '0',
        gross: '0',
    };
    let checkedValue = ZERO;
    let net = ZERO;
    let gross = ZERO;
    for (const check of lastChecks(checks)) {
        const judged = judgeCheck(check, periodEnd);
        if (judged.outcome === 'NOT_PRODUCED') {
            figures.notProduced += 1;
            continue;
        }
        if (check.bookedOn === null) figures.notBooked += 1;
        else {
            figures.checked.documents += 1;
            if (check.bookedValue === null) figures.checked.withoutValue += 1;
            else checkedValue += abs(toMillionths(check.bookedValue));
        }
        if (judged.outcome === 'BOOKED_TOO_LATE') figures.tooLate += 1;
        if (judged.outcome === 'BOOKED_TOO_EARLY') figures.tooEarly += 1;
        if (!judged.isError) continue;
        figures.errors += 1;
        if (judged.correction === null) {
            figures.errorsWithoutValue += 1;
            continue;
        }
        const correction = toMillionths(judged.correction);
        net += correction;
        gross += abs(correction);
    }
    figures.checked.value = fromMillionths(checkedValue);
    figures.net = fromMillionths(net);
    figures.gross = fromMillionths(gross);
    return figures;
}

// ─── Numbers that are missing ───

/**
 * Numbers of one way that are missing from a run of whole numbers. Only when at least four
 * of five numbers are whole and they lie in a run of at most twice as many: a question to
 * ask, never an error, because a supplier numbers its own documents.
 */
export function missingNumbers(docNos: readonly string[]): string[] {
    const all = [...new Set(docNos)];
    const whole = all.filter((one) => /^\d{1,15}$/.test(one));
    if (whole.length < 2 || whole.length * 5 < all.length * 4) return [];
    const numbers = whole.map((one) => BigInt(one));
    const [low, high] = [numbers.reduce((a, b) => (b < a ? b : a)), numbers.reduce((a, b) => (b > a ? b : a))];
    if (high - low + BigInt(1) > BigInt(whole.length * 2)) return [];
    // Written with the width the numbers share, when they share one.
    const width = whole.every((one) => one.length === whole[0]!.length) ? whole[0]!.length : 0;
    const have = new Set(numbers.map(String));
    const missing: string[] = [];
    for (let at = low + BigInt(1); at < high && missing.length < CUTOFF_MISSING_MAX; at += BigInt(1)) {
        if (!have.has(String(at))) missing.push(String(at).padStart(width, '0'));
    }
    return missing;
}
