/**
 * GOODS THAT DO NOT MOVE (Infleqt Audit 7d): what the auditor chooses, how old an item
 * of the stock list is, how many years its stock would last, and what a run says. The
 * calculation itself is one statement (`repositories/AuditInventoryAgeingSql.ts`); a
 * plain walk over the lines in the tests (`tests/helpers/inventory-ageing-reference.ts`)
 * holds it to these rules, which `judgeAgeing` is the one statement of:
 *
 *   - The age is the list's day less the day aged from, in days. Only an item with a
 *     quantity above zero is aged.
 *   - Aged from the last issue (or, by the auditor's choice, the last movement of any
 *     kind) on or before the list's day. Movement types the auditor ticks (count
 *     corrections, write-offs, returns from customers) are in no date and no quantity.
 *   - New goods: counting back over the receipts from the newest until they cover the
 *     quantity on hand, the goods are no older than the oldest receipt needed. That day
 *     is used when it is later. It supposes that older goods left first. Only an item
 *     that step 1 does not already call moving is counted back.
 *   - When nothing tells, the day before the data starts is the latest the item can have
 *     moved, and the age is "at least" so many days. Never a guess.
 *   - Years of stock: the quantity on hand by what was issued in the last 365 days, or in
 *     the days the data covers, if at least 90. Nothing issued gives no figure.
 *   - The limits are the auditor's. No standard sets them, and no write-down is proposed.
 *
 * Quantities are decimal text; days are `YYYY-MM-DD`. Pure.
 */
import { fromMillionths, toMillionths } from '../audit-datasets/kinds';

/** Another number when a rule changes; a run keeps its own. */
export const AGEING_FORMULA_VERSION = 1;

export const AGEING_OUTCOMES = ['OBSOLETE', 'SLOW', 'MANY_YEARS_OF_STOCK', 'NOT_TESTED'] as const;
export type AgeingOutcome = (typeof AGEING_OUTCOMES)[number];
/** What is found, and decided about. */
export const AGEING_FOUND = ['OBSOLETE', 'SLOW', 'MANY_YEARS_OF_STOCK'] as const satisfies readonly AgeingOutcome[];
export type AgeingFound = (typeof AGEING_FOUND)[number];

export const AGEING_WHY_NOT = ['MOVEMENTS_TOO_SHORT', 'LAST_MOVEMENT_MISSING', 'DATE_AFTER_LIST_DAY', 'QUANTITY_NOT_POSITIVE'] as const;
export type AgeingWhyNot = (typeof AGEING_WHY_NOT)[number];

export const AGEING_WARNINGS = ['FLOW_READ_BY_SIGN', 'DATA_ENDS_EARLIER', 'MOVED_AFTER_LIST_DAY', 'ADJUSTMENTS_NOT_TOLD_APART', 'FIRST_DAY_TAKEN_AS_OPENING'] as const;
export type AgeingWarning = (typeof AGEING_WARNINGS)[number];

/**
 * What an auditor says of an item found (owner decision, 2026-12-30): it needs a
 * write-down, the client wrote it down already, it was sold since the list's day at
 * least at what it is carried at, it is kept on purpose (spare parts, seasonal goods),
 * or another reason, said in the note.
 */
export const AGEING_DECISION_CODES = ['ERROR', 'WRITTEN_DOWN_ELSEWHERE', 'SOLD_SINCE', 'KEPT_ON_PURPOSE', 'OTHER'] as const;
export type AgeingDecisionCode = (typeof AGEING_DECISION_CODES)[number];

export const MOVEMENT_FILES_MAX = 5;
export const AGEING_DAYS_MAX = 3_650;
/** Years of stock are worked out from at least so many days of data. */
export const YEARS_FROM_DAYS_AT_LEAST = 90;
export const YEAR_DAYS = 365;

export type AgeingBasis = 'LAST_ISSUE' | 'ANY_MOVEMENT';

/** What an ageing is made with, as it is kept on the run. */
export interface AgeingParameters {
    /** Null: every product group. In it, null is what has none. */
    groups: Array<string | null> | null;
    source:
        | {
              from: 'MOVEMENTS';
              /** One to five files, which together cover every day up to the list's day, and do not meet. */
              datasetIds: string[];
              basis: AgeingBasis;
              /** Movement types that are no purchase, use or sale, as the files write them; null is a line with none. In no date and no quantity. */
              leftOut: Array<string | null>;
          }
        | { from: 'LIST' };
    /** Both included: `slowDays` < `obsoleteDays`. */
    slowDays: number;
    obsoleteDays: number;
    /** More years of stock than this is listed. Decimal text. */
    yearsLimit: string;
}

/** What a form proposes. They are the auditor's, and the page says that no standard sets them. */
export const AGEING_PROPOSED = { slowDays: 180, obsoleteDays: 365, yearsLimit: '2', basis: 'LAST_ISSUE' } as const satisfies { slowDays: number; obsoleteDays: number; yearsLimit: string; basis: AgeingBasis };

// ─── Days ───

const DAY_MS = 86_400_000;
const dayMs = (day: string) => Date.parse(`${day}T00:00:00Z`);
/** `later` less `earlier`, in days. */
export const daysBetween = (earlier: string, later: string): number => Math.round((dayMs(later) - dayMs(earlier)) / DAY_MS);
export const shiftDay = (day: string, days: number): string => new Date(dayMs(day) + days * DAY_MS).toISOString().slice(0, 10);

// ─── One item ───

/** A receipt, as it counts back: its day and its quantity. */
export interface Receipt {
    on: string;
    quantity: string;
}

/** What is known of one item, every ticked type left out and nothing after the list's day. */
export interface ItemToAge {
    quantity: string | null;
    /** The item has lines in more than one unit: aged by its last movement only, and with no years of stock. */
    severalUnits: boolean;
    /** From movements: */
    lastOut: string | null;
    lastIn: string | null;
    /** Its receipts, the newest first (only those needed are read). */
    receipts: readonly Receipt[];
    /** It has an opening balance in the data. */
    hasOpening: boolean;
    /** What was issued in the days `issuedOverDays` names, without a sign. */
    issued: string | null;
    /** From the list itself: its own last-movement date, and whether a line of it had none. */
    listLastMovement?: string | null;
    listLastMovementMissing?: boolean;
}

/** What the data is, over every item. */
export interface DataToAge {
    listDay: string;
    from: 'MOVEMENTS' | 'LIST';
    basis: AgeingBasis;
    /** The first day of the data. Null: from the list. */
    firstDay: string | null;
    /** The data has opening balances (or its first day's receipts are taken as such). */
    hasOpenings: boolean;
    slowDays: number;
    obsoleteDays: number;
    yearsLimit: string;
}

export interface AgedItem {
    /** Null: it moves. */
    outcome: AgeingOutcome | null;
    whyNot: AgeingWhyNot | null;
    /** Beside each other, always. */
    lastOutOn: string | null;
    lastMovementOn: string | null;
    agedFromOn: string | null;
    ageDays: number | null;
    /** The data does not reach back far enough: the age is at least this. */
    ageAtLeast: boolean;
    /** Slow, and whether it is obsolete cannot be told. */
    obsoleteUnknown: boolean;
    /** Received since the day aged from, when that does not cover the quantity on hand. */
    receivedSince: string | null;
    issuedInYear: string | null;
    yearsOfStock: string | null;
}

const ZERO = BigInt(0);
const MILLION = BigInt(1_000_000);
const later = (one: string | null, other: string | null) => (one === null ? other : other === null ? one : one > other ? one : other);

/** The day the receipts, counted back from the newest, cover the quantity; null: they do not. */
export function coveredSince(receipts: readonly Receipt[], quantity: string): string | null {
    const needed = toMillionths(quantity);
    let got = ZERO;
    for (const receipt of receipts) {
        got += toMillionths(receipt.quantity);
        if (got >= needed) return receipt.on;
    }
    return null;
}

/** `quantity ÷ issued × days ÷ 365`, rounded half away from zero to six places. Null: nothing was issued. */
export function yearsOfStockOf(quantity: string, issued: string | null, days: number): string | null {
    if (issued === null) return null;
    const out = toMillionths(issued);
    if (out <= ZERO) return null;
    // The days first: a quantity times a price is a line's value, which only kinds.ts works out.
    const top = BigInt(days) * MILLION * BigInt(2) * toMillionths(quantity);
    const bottom = out * BigInt(YEAR_DAYS);
    const doubled = top / bottom;
    return fromMillionths((doubled + BigInt(1)) / BigInt(2));
}

/** The days years of stock are worked out over, or null when the data covers fewer than 90. */
export function daysForYears(data: Pick<DataToAge, 'listDay' | 'firstDay'>): number | null {
    if (data.firstDay === null) return null;
    const covered = daysBetween(data.firstDay, data.listDay) + 1;
    if (covered < YEARS_FROM_DAYS_AT_LEAST) return null;
    return Math.min(covered, YEAR_DAYS);
}

/** The one statement of the rules: how old one item is and what it is. */
export function judgeAgeing(item: ItemToAge, data: DataToAge): AgedItem {
    const none: AgedItem = { outcome: null, whyNot: null, lastOutOn: item.lastOut, lastMovementOn: later(item.lastIn, item.lastOut), agedFromOn: null, ageDays: null, ageAtLeast: false, obsoleteUnknown: false, receivedSince: null, issuedInYear: null, yearsOfStock: null };
    const notTested = (whyNot: AgeingWhyNot, beside: Partial<AgedItem> = {}): AgedItem => ({ ...none, ...beside, outcome: 'NOT_TESTED', whyNot });
    if (item.quantity === null || toMillionths(item.quantity) <= ZERO) return notTested('QUANTITY_NOT_POSITIVE');

    if (data.from === 'LIST') {
        const own = item.listLastMovement ?? null;
        const listed = { ...none, lastOutOn: null, lastMovementOn: own };
        if (item.listLastMovementMissing || own === null) return notTested('LAST_MOVEMENT_MISSING', listed);
        if (own > data.listDay) return notTested('DATE_AFTER_LIST_DAY', listed);
        return outcomeOf({ ...listed, agedFromOn: own, ageDays: daysBetween(own, data.listDay) }, data, null);
    }

    // Step 1.
    const byBasis = data.basis === 'LAST_ISSUE' && !item.severalUnits ? item.lastOut : later(item.lastIn, item.lastOut);
    let agedFrom = byBasis;
    let atLeast = false;
    if (agedFrom === null) {
        const firstReceipt = item.receipts.at(-1)?.on ?? null;
        if (data.hasOpenings && !item.hasOpening && firstReceipt !== null) agedFrom = firstReceipt;
        else {
            agedFrom = shiftDay(data.firstDay!, -1);
            atLeast = true;
        }
    }
    // Step 2: new goods. An item in several units cannot be counted back, and one that step 1 already
    // calls moving is left as it is: no receipt makes it older, and its age stays the one step 1 gave.
    let receivedSince: string | null = null;
    if (!item.severalUnits && (atLeast || daysBetween(agedFrom, data.listDay) >= data.slowDays)) {
        const covered = coveredSince(item.receipts, item.quantity);
        if (covered !== null && covered > agedFrom) {
            agedFrom = covered;
            atLeast = false;
        } else if (covered === null) {
            const since = item.receipts.filter(({ on }) => on > agedFrom!).reduce((sum, { quantity }) => sum + toMillionths(quantity), ZERO);
            if (since > ZERO) receivedSince = fromMillionths(since);
        }
    }
    const days = daysForYears(data);
    const issuedInYear = days === null || item.severalUnits ? null : item.issued;
    const years = days === null || item.severalUnits ? null : yearsOfStockOf(item.quantity, item.issued, days);
    return outcomeOf({ ...none, agedFromOn: agedFrom, ageDays: daysBetween(agedFrom, data.listDay), ageAtLeast: atLeast, receivedSince, issuedInYear }, data, years);
}

function outcomeOf(aged: AgedItem, data: DataToAge, years: string | null): AgedItem {
    const age = aged.ageDays!;
    const withYears = { ...aged, yearsOfStock: years };
    if (age >= data.obsoleteDays) return { ...withYears, outcome: 'OBSOLETE' };
    if (age >= data.slowDays) return { ...withYears, outcome: 'SLOW', obsoleteUnknown: aged.ageAtLeast };
    if (years !== null && toMillionths(years) > toMillionths(data.yearsLimit)) return { ...withYears, outcome: 'MANY_YEARS_OF_STOCK' };
    if (aged.ageAtLeast) return { ...withYears, outcome: 'NOT_TESTED', whyNot: 'MOVEMENTS_TOO_SHORT' };
    return withYears;
}

// ─── Several files ───

export interface MovementFilePeriod {
    datasetId: string;
    periodStart: string | null;
    periodEnd: string;
}

/** Why files of movements cannot be read together up to the list's day: the gap, or the two that meet. */
export type CoverageProblem = { problem: 'PERIOD_NOT_COVERED'; from: string; to: string } | { problem: 'DATASETS_OVERLAP'; datasetIds: [string, string] };

/** Together they cover every day from the first to the list's day, and do not meet. */
export function coverageOf(files: readonly MovementFilePeriod[], listDay: string): { firstDay: string } | CoverageProblem {
    const sorted = [...files].sort((a, b) => ((a.periodStart ?? a.periodEnd) < (b.periodStart ?? b.periodEnd) ? -1 : 1));
    for (let i = 1; i < sorted.length; i++) {
        const [before, after] = [sorted[i - 1]!, sorted[i]!];
        const starts = after.periodStart ?? after.periodEnd;
        if (starts <= before.periodEnd) return { problem: 'DATASETS_OVERLAP', datasetIds: [before.datasetId, after.datasetId] };
        if (starts > shiftDay(before.periodEnd, 1)) return { problem: 'PERIOD_NOT_COVERED', from: shiftDay(before.periodEnd, 1), to: shiftDay(starts, -1) };
    }
    const last = sorted.at(-1)!.periodEnd;
    if (last < listDay) return { problem: 'PERIOD_NOT_COVERED', from: shiftDay(last, 1), to: listDay };
    const first = sorted[0]!.periodStart ?? sorted[0]!.periodEnd;
    if (first > listDay) return { problem: 'PERIOD_NOT_COVERED', from: listDay, to: shiftDay(first, -1) };
    return { firstDay: first };
}

// ─── An opening balance written as a receipt ───

/**
 * The first day's receipts are an opening balance when most of the items received that
 * day have no other movement on it, and they are at least half of the items to age.
 * Weaker than the comparison's rule, because no list of that day is there to compare with.
 */
export function firstDayIsOpening({ receivedOnFirstDay, onlyReceivedOnFirstDay, items }: { receivedOnFirstDay: number; onlyReceivedOnFirstDay: number; items: number }): boolean {
    return receivedOnFirstDay > 0 && onlyReceivedOnFirstDay * 2 > receivedOnFirstDay && receivedOnFirstDay * 2 >= items;
}

// ─── What a run says ───

export interface AgeingItemsAt {
    items: number;
    value: string;
}

/** Exact, over every item of the groups chosen with a quantity above zero, and those without beside. */
export interface AgeingFigures {
    all: AgeingItemsAt;
    /** Quantity 0: there is nothing to age. In no other figure. */
    nothingInStock: number;
    /** Aged and found moving. */
    moving: AgeingItemsAt;
    found: Record<AgeingFound, AgeingItemsAt>;
    /** Slow, and whether obsolete cannot be told. */
    obsoleteUnknown: AgeingItemsAt;
    /** Aged by "at least". */
    atLeast: number;
    notTested: Array<AgeingItemsAt & { why: AgeingWhyNot }>;
    /** Items with no value, or only a part of it. */
    unknown: number;
    /** Of the ticked movement types: lines, quantity without a sign, and value where the lines have one. */
    leftOut: { lines: number; quantity: string; value: string } | null;
    /** Listed items that moved after the list's day. */
    movedAfter: number;
    /** The first and last day of the data, and the days years of stock are over. */
    firstDay: string | null;
    lastDay: string | null;
    yearDays: number | null;
    listed: Record<AgeingOutcome, number>;
}
