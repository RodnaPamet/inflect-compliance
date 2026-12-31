/**
 * A COUNT ON ANOTHER DAY (Infleqt Audit 7e): what a test count says of the day of a stock
 * list it was not counted on, brought there through the movements in between.
 *
 *   - Each line has its own day: the day of its parts, unless a later record of its place
 *     corrects it. Parts on different days are not compared.
 *   - A count is first brought to one edge of its day with what moved that day on the
 *     wrong side of it: one counted at the start stands at the end of the day before.
 *   - Then the net movement of the days between is taken off or added. Movement types the
 *     auditor ticks as only correcting the books after a count are left out, and shown.
 *     A transfer moves nothing of the item, and an opening balance is no movement.
 *   - By place when the movements name places and their transfers have both ends; else
 *     by item when the item lies in one place only; else over every place of the item
 *     when all of them were counted. Otherwise the line is not compared, and says why.
 *   - Nothing is said of the whole while a drawn line is not compared: the lines are
 *     named instead (`results.ts`, `projectionOf`).
 *
 * Pure. Whole millionths all the way, as the count's own results.
 */
import { fromMillionths, toMillionths } from '@/lib/audit-datasets/kinds';
import { dayOf, isSameUnit, standingOf, type CountMoment } from './count';
import { shiftDay, type MovementFilePeriod } from './ageing';
import type { CountedEntry } from './results';

const ZERO = BigInt(0);

/** Raised when what a comparison does changes; a conclusion keeps the one it was given under. */
export const COMPARISON_FORMULA_VERSION = 1;

export const COMPARISON_OUTCOMES = ['SHORTAGE', 'SURPLUS', 'EQUAL', 'NOT_COMPARED'] as const;
export type ComparisonOutcome = (typeof COMPARISON_OUTCOMES)[number];
/** What may be decided about: a difference. */
export const COMPARISON_FOUND = ['SHORTAGE', 'SURPLUS'] as const satisfies readonly ComparisonOutcome[];
export type ComparisonFound = (typeof COMPARISON_FOUND)[number];

/** Why a line has no difference at the list's day, the first that is so. */
export const COMPARISON_WHY_NOT = [
    'TO_COUNT',
    'WITHDRAWN',
    'NOT_IN_THIS_LIST',
    'ITEM_HAS_SEVERAL_UNITS',
    'UNITS_DIFFER',
    'PARTS_ON_DIFFERENT_DAYS',
    'TRANSFERS_IN_PERIOD',
    'MOVEMENTS_WITHOUT_PLACE',
    /** All the item's places were counted and added up, and together they differ. */
    'PLACES_ADDED_DIFFER',
] as const;
export type ComparisonWhyNot = (typeof COMPARISON_WHY_NOT)[number];

/** How the movements between were taken for a line. */
export const COMPARED_BY = ['SAME_DAY', 'NO_MOVEMENT', 'PLACE', 'ITEM', 'ALL_PLACES', 'NOT_COUNTED'] as const;
export type ComparedBy = (typeof COMPARED_BY)[number];

export const COMPARISON_WARNINGS = [
    /** The files end before the last day needed. */
    'DATA_ENDS_EARLIER',
    /** A file has no movement types, so a correction after the count cannot be left out. */
    'ADJUSTMENTS_NOT_TOLD_APART',
    /** A file says in and out only by the sign of its quantities. */
    'FLOW_READ_BY_SIGN',
    /** On a file's first day, receipts equal the list's quantity for some lines: fewer than half of them. */
    'FIRST_DAY_RECEIPTS',
    /** The list compared with is not the one the count was drawn from, so nothing is said of the whole. */
    'ANOTHER_LIST',
] as const;
export type ComparisonWarning = (typeof COMPARISON_WARNINGS)[number];

/** Of a row of a comparison, a difference in quantity. */
export const COMPARISON_DECISION_CODES = ['ERROR', 'GOODS_IN_TRANSIT', 'MOVED_DURING_COUNT', 'UNIT_DIFFERENCE', 'CORRECTED_AFTER_COUNT', 'OTHER'] as const;
export type ComparisonDecisionCode = (typeof COMPARISON_DECISION_CODES)[number];

/** Movement files beside a comparison, as for an ageing. */
export const COMPARISON_MOVEMENT_FILES_MAX = 5;
/** The days between a count and the list's day, at most. */
export const COMPARISON_DAYS_MAX = 366;

export interface ComparisonParameters {
    countId: string;
    /** The stock list compared with: the count's own, or another of the audit. */
    listDatasetId: string;
    listIsCountsOwn: boolean;
    /** Sorted. Empty when no line needs any. */
    datasetIds: string[];
    /** The movement types that only correct the books after a count. In them, null is what has no type. */
    leftOut: (string | null)[];
}

// ─── Days ───

/** The first and the last day the movements must cover, or null when every line is at the list's day. */
export function daysNeeded(edges: readonly string[], listDay: string): { from: string; to: string } | null {
    const before = edges.filter((day) => day < listDay);
    const after = edges.filter((day) => day > listDay);
    if (before.length === 0 && after.length === 0) return null;
    const from = before.length > 0 ? shiftDay(before.reduce((a, b) => (a < b ? a : b)), 1) : shiftDay(listDay, 1);
    const to = after.length > 0 ? after.reduce((a, b) => (a > b ? a : b)) : listDay;
    return { from, to };
}

export type CoverageBetween = { ok: true } | { problem: 'PERIOD_NOT_COVERED'; from: string; to: string } | { problem: 'DATASETS_OVERLAP'; datasetIds: [string, string] };

/** Whether the files together cover every day from `from` to `to` once. */
export function coverageBetween(files: readonly MovementFilePeriod[], from: string, to: string): CoverageBetween {
    if (files.length === 0) return { problem: 'PERIOD_NOT_COVERED', from, to };
    const sorted = [...files].sort((a, b) => ((a.periodStart ?? a.periodEnd) < (b.periodStart ?? b.periodEnd) ? -1 : 1));
    for (let i = 1; i < sorted.length; i++) {
        const [before, after] = [sorted[i - 1]!, sorted[i]!];
        if ((after.periodStart ?? after.periodEnd) <= before.periodEnd) return { problem: 'DATASETS_OVERLAP', datasetIds: [before.datasetId, after.datasetId] };
    }
    // Walk the days from the first needed: each file takes them on from where the last one ended.
    let next = from;
    for (const file of sorted) {
        if (file.periodEnd < next) continue;
        const starts = file.periodStart ?? file.periodEnd;
        if (starts > next) return { problem: 'PERIOD_NOT_COVERED', from: next, to: shiftDay(starts, -1) < to ? shiftDay(starts, -1) : to };
        next = shiftDay(file.periodEnd, 1);
        if (next > to) return { ok: true };
    }
    return { problem: 'PERIOD_NOT_COVERED', from: next, to };
}

/** One edge of a part's day and what it stands for there: at the start, it stands at the end of the day before. */
export function edgeOf(
    part: Pick<CountedEntry, 'quantity' | 'notClients' | 'cameIn' | 'wentOut' | 'countedOn' | 'recordedAt'>,
    count: { countMoment: CountMoment },
    placeRecords: ReadonlyArray<{ countedOn: string | null; countMoment: CountMoment | null; recordedAt: string }>,
): { day: string; quantity: bigint } {
    const { countedOn, countMoment } = dayOf(part, count, placeRecords);
    const counted = toMillionths(part.quantity ?? '0') - toMillionths(part.notClients);
    const [cameIn, wentOut] = [toMillionths(part.cameIn), toMillionths(part.wentOut)];
    return countMoment === 'START_OF_DAY' ? { day: shiftDay(countedOn, -1), quantity: counted - cameIn + wentOut } : { day: countedOn, quantity: counted + cameIn - wentOut };
}

// ─── What is read ───

/** A line of the count, with what it is compared with. */
export interface LineToCompare {
    id: string;
    itemCode: string | null;
    /** `''` when it has none. */
    place: string;
    unit: string | null;
    entries: readonly CountedEntry[];
    placeRecords: ReadonlyArray<{ countedOn: string | null; countMoment: CountMoment | null; recordedAt: string }>;
    /** What the list compared with has of it there. Null: nothing. */
    list: null | {
        /** Null: it is in more than one unit there. */
        quantity: string | null;
        value: string | null;
        unit: string | null;
    };
    /** The places the list has the item in, `''` for what has none. */
    listPlaces: readonly string[];
}

/** Movements of one item in one place on one day, all of one flow, ticked or not. */
export interface MovementDay {
    itemCode: string;
    /** `''`: the line names no place. */
    place: string;
    onDate: string;
    flow: 'IN' | 'OUT' | 'TRANSFER';
    ticked: boolean;
    lines: number;
    /** Signed as stored: an issue is below zero. */
    quantity: string;
    /** Null: a line of it has no value. */
    value: string | null;
    /** The units its lines name, those without one left out. */
    units: readonly string[];
}

export interface FirstDay {
    datasetId: string;
    day: string;
}

// ─── What it finds ───

export interface ComparedLine {
    lineId: string;
    outcome: ComparisonOutcome;
    whyNot: ComparisonWhyNot | null;
    comparedBy: ComparedBy | null;
    /** What was counted of the client's goods, as typed. */
    counted: string | null;
    /** At the edge of its day; and the day. */
    adjusted: string | null;
    edgeDay: string | null;
    /** What was taken off or added, with the sign it was applied with. */
    moved: string | null;
    /** At the end of the list's day. Of the whole item for `ALL_PLACES`. */
    atListDay: string | null;
    listQuantity: string | null;
    listValue: string | null;
    /** `atListDay` less the list. Null exactly when it is not compared. */
    difference: string | null;
    /** In the list's currency. Null also without a value or a quantity above zero. */
    differenceValue: string | null;
    signs: string[];
}

export interface ComparisonFigures {
    lines: number;
    /** By outcome: lines, and the differences in value where they have one. */
    outcomes: Record<ComparisonOutcome, { lines: number; value: string; withoutValue: number }>;
    notCompared: Array<{ why: ComparisonWhyNot; lines: number }>;
    comparedBy: Array<{ by: ComparedBy; lines: number }>;
    /** The movements used, and those left out as only correcting the books. */
    used: { lines: number; value: string; withoutValue: number };
    leftOut: { lines: number; quantity: string; value: string };
    /** Lines whose first-day receipts equal the list's quantity, fewer than half. */
    firstDayReceipts: number;
    /** The days the movements were read for, and the last day a file has a movement on. */
    days: { from: string; to: string } | null;
    lastDay: string | null;
}

export type ComparisonRefusal = { reason: 'OPENING_READ_AS_RECEIPTS'; datasetId: string; day: string; lines: number; of: number };

const abs = (value: bigint) => (value < ZERO ? -value : value);
const rounded = (amount: bigint, by: bigint) => (by === ZERO ? ZERO : (amount * BigInt(2) + (amount < ZERO ? -by : by)) / (BigInt(2) * by));

/** The part of the list's value that goes with a part of its quantity. */
function worthOf(list: { quantity: string | null; value: string | null }, quantity: bigint): string | null {
    if (list.quantity === null || list.value === null) return null;
    const pieces = toMillionths(list.quantity);
    if (pieces <= ZERO) return null;
    const worth = toMillionths(list.value);
    return fromMillionths(rounded(worth * quantity, pieces));
}

interface Rolled {
    net: bigint;
    rule: ComparedBy;
}

/** The movements of one item between two days, by the first rule that works, or why none does. */
function rollOf(line: LineToCompare, others: readonly LineToCompare[], moves: readonly MovementDay[], from: string, to: string): Rolled | { why: ComparisonWhyNot } | 'ALL_PLACES' {
    const inRange = moves.filter((move) => move.onDate >= from && move.onDate <= to && !move.ticked);
    if (inRange.length === 0) return { net: ZERO, rule: 'NO_MOVEMENT' };
    if (line.unit !== null && inRange.some(({ units }) => units.some((unit) => !isSameUnit(unit, line.unit)))) return { why: 'UNITS_DIFFER' };
    const sum = (of: readonly MovementDay[]) => of.reduce((all, { quantity }) => all + toMillionths(quantity), ZERO);
    const transfers = inRange.filter(({ flow }) => flow === 'TRANSFER');
    const transfersMeet = sum(transfers) === ZERO;
    // 1. The movements name places, and each transfer has both ends.
    if (inRange.every(({ place }) => place !== '') && transfersMeet && line.place !== '') return { net: sum(inRange.filter(({ place }) => place === line.place)), rule: 'PLACE' };
    const itemNet = sum(inRange.filter(({ flow }) => flow !== 'TRANSFER'));
    // 2. The item lies in one place only, in the list and in the count.
    const listPlaces = new Set(line.listPlaces);
    if (others.length === 1 && listPlaces.size <= 1 && (listPlaces.size === 0 || listPlaces.has(line.place))) return { net: itemNet, rule: 'ITEM' };
    // 3. Every place that holds it was counted.
    const counted = new Set(others.map(({ place }) => place));
    if (listPlaces.size > 0 && [...listPlaces].every((place) => counted.has(place))) return 'ALL_PLACES';
    return { why: transfersMeet ? 'MOVEMENTS_WITHOUT_PLACE' : 'TRANSFERS_IN_PERIOD' };
}

interface Edge {
    day: string;
    quantity: bigint;
}

/** One edge for the whole line, or the parts are on different days. */
function edgeOfLine(line: LineToCompare, count: { countMoment: CountMoment }): Edge | 'DIFFERENT_DAYS' | null {
    const { parts } = standingOf(line.entries);
    if (parts.length === 0) return null;
    const edges = parts.map((part) => edgeOf(part, count, line.placeRecords));
    if (edges.some(({ day }) => day !== edges[0]!.day)) return 'DIFFERENT_DAYS';
    return { day: edges[0]!.day, quantity: edges.reduce((all, { quantity }) => all + quantity, ZERO) };
}

export interface CountToCompare {
    countMoment: CountMoment;
    listDay: string;
    lines: readonly LineToCompare[];
    moves: readonly MovementDay[];
    /** The first day of each file of movements that the comparison reads. */
    firstDays: readonly FirstDay[];
}

export interface Compared {
    lines: ComparedLine[];
    /** Lines whose edge falls on a day between, with the days their movements are read for. */
    days: { from: string; to: string } | null;
    firstDayReceipts: number;
    refusal: ComparisonRefusal | null;
}

/** The edges of the lines the movements are needed for, so the files can be asked for before anything is read. */
export function edgesOf(lines: readonly LineToCompare[], count: { countMoment: CountMoment }): string[] {
    return lines.flatMap((line) => {
        const edge = edgeOfLine(line, count);
        return edge === null || edge === 'DIFFERENT_DAYS' ? [] : [edge.day];
    });
}

export function compareCount(count: CountToCompare): Compared {
    const { listDay } = count;
    const byItem = Map.groupBy(count.lines.filter(({ itemCode }) => itemCode !== null), ({ itemCode }) => itemCode!);
    const movesOf = Map.groupBy(count.moves, ({ itemCode }) => itemCode);
    const edges = new Map(count.lines.map((line) => [line.id, edgeOfLine(line, count)]));
    const days = daysNeeded([...edges.values()].flatMap((edge) => (edge === null || edge === 'DIFFERENT_DAYS' ? [] : [edge.day])), listDay);

    const result = new Map<string, ComparedLine>();
    const allPlaces = new Set<string>();
    for (const line of count.lines) {
        const { state, parts } = standingOf(line.entries);
        const counted = state === 'COUNTED' ? fromMillionths(parts.reduce((all, part) => all + toMillionths(part.quantity ?? '0') - toMillionths(part.notClients), ZERO)) : null;
        const signs = [
            ...(parts.some(({ kind }) => kind === 'CHECKED_OTHERWISE') ? ['CHECKED_OTHERWISE'] : []),
            ...(state === 'NOT_COUNTED' ? ['NOT_COUNTED'] : []),
        ];
        const base = { lineId: line.id, counted, adjusted: null, edgeDay: null, moved: null, atListDay: null, listQuantity: line.list?.quantity ?? null, listValue: line.list?.value ?? null, difference: null, differenceValue: null, signs };
        const notCompared = (why: ComparisonWhyNot, more: Partial<ComparedLine> = {}): ComparedLine => ({ ...base, outcome: 'NOT_COMPARED', whyNot: why, comparedBy: null, ...more });
        const withDifference = (atListDay: bigint, more: Partial<ComparedLine>): ComparedLine => {
            const difference = atListDay - toMillionths(line.list!.quantity!);
            return {
                ...base,
                outcome: difference < ZERO ? 'SHORTAGE' : difference > ZERO ? 'SURPLUS' : 'EQUAL',
                whyNot: null,
                comparedBy: null,
                atListDay: fromMillionths(atListDay),
                difference: fromMillionths(difference),
                differenceValue: worthOf(line.list!, difference),
                ...more,
            };
        };
        if (state === 'TO_COUNT' || state === 'WITHDRAWN') {
            result.set(line.id, notCompared(state));
            continue;
        }
        if (line.list === null) {
            result.set(line.id, notCompared('NOT_IN_THIS_LIST'));
            continue;
        }
        if (line.list.quantity === null) {
            result.set(line.id, notCompared('ITEM_HAS_SEVERAL_UNITS'));
            continue;
        }
        if (line.unit !== null && line.list.unit !== null && !isSameUnit(line.unit, line.list.unit)) {
            result.set(line.id, notCompared('UNITS_DIFFER'));
            continue;
        }
        // Goods nobody saw are a whole error, wherever the day.
        if (state === 'NOT_COUNTED') {
            result.set(line.id, withDifference(ZERO, { comparedBy: 'NOT_COUNTED' }));
            continue;
        }
        const edge = edges.get(line.id)!;
        if (edge === 'DIFFERENT_DAYS') {
            result.set(line.id, notCompared('PARTS_ON_DIFFERENT_DAYS'));
            continue;
        }
        const at = { adjusted: fromMillionths(edge!.quantity), edgeDay: edge!.day };
        if (edge!.day === listDay) {
            result.set(line.id, withDifference(edge!.quantity, { ...at, moved: '0', comparedBy: 'SAME_DAY' }));
            continue;
        }
        const [from, to, sign] = edge!.day < listDay ? [shiftDay(edge!.day, 1), listDay, BigInt(1)] : [shiftDay(listDay, 1), edge!.day, BigInt(-1)];
        const others = byItem.get(line.itemCode!) ?? [line];
        const rolled = rollOf(line, others, movesOf.get(line.itemCode!) ?? [], from, to);
        if (rolled === 'ALL_PLACES') {
            allPlaces.add(line.itemCode!);
            result.set(line.id, notCompared('PLACES_ADDED_DIFFER', at));
            continue;
        }
        if ('why' in rolled) {
            result.set(line.id, notCompared(rolled.why, at));
            continue;
        }
        result.set(line.id, withDifference(edge!.quantity + sign * rolled.net, { ...at, moved: fromMillionths(sign * rolled.net), comparedBy: rolled.rule }));
    }

    // Rule 3: the item over all its places, which must be at one edge and each comparable on its own terms.
    for (const itemCode of allPlaces) {
        const lines = byItem.get(itemCode)!;
        const its = lines.map((line) => ({ line, edge: edges.get(line.id), compared: result.get(line.id)! }));
        const ready = its.every(({ edge, compared }) => edge !== null && edge !== 'DIFFERENT_DAYS' && (compared.whyNot === 'PLACES_ADDED_DIFFER' || compared.comparedBy !== null));
        const day = its[0]!.edge;
        if (!ready || day === undefined || day === null || day === 'DIFFERENT_DAYS' || its.some(({ edge }) => (edge as Edge).day !== day.day)) {
            for (const { line, compared } of its) if (compared.whyNot === 'PLACES_ADDED_DIFFER') result.set(line.id, { ...compared, whyNot: 'MOVEMENTS_WITHOUT_PLACE' });
            continue;
        }
        const [from, to, sign] = day.day < listDay ? [shiftDay(day.day, 1), listDay, BigInt(1)] : [shiftDay(listDay, 1), day.day, BigInt(-1)];
        const net = (movesOf.get(itemCode) ?? []).filter((move) => move.onDate >= from && move.onDate <= to && !move.ticked && move.flow !== 'TRANSFER').reduce((all, { quantity }) => all + toMillionths(quantity), ZERO);
        const total = its.reduce((all, { edge }) => all + (edge as Edge).quantity, ZERO) + sign * net;
        const book = its.reduce((all, { line }) => all + toMillionths(line.list!.quantity!), ZERO);
        for (const { line, compared } of its) {
            if (total === book) {
                // No difference over the item means none in each of its places.
                result.set(line.id, { ...compared, outcome: 'EQUAL', whyNot: null, comparedBy: 'ALL_PLACES', moved: fromMillionths(sign * net), atListDay: line.list!.quantity, difference: '0', differenceValue: worthOf(line.list!, ZERO) });
            } else {
                result.set(line.id, { ...compared, comparedBy: 'ALL_PLACES', moved: fromMillionths(sign * net), atListDay: fromMillionths(total), listQuantity: fromMillionths(book), signs: [...compared.signs, 'ITEM_TOTAL'] });
            }
        }
    }

    // An opening balance written as receipts: a file's first day is one of the days added,
    // and its receipts that day equal the list's quantity for half or more of the lines.
    let firstDayReceipts = 0;
    let refusal: ComparisonRefusal | null = null;
    for (const { datasetId, day } of count.firstDays) {
        const concerned = count.lines.filter((line) => {
            const edge = edges.get(line.id);
            if (edge === null || edge === undefined || edge === 'DIFFERENT_DAYS' || line.list?.quantity == null || toMillionths(line.list.quantity) === ZERO) return false;
            const [from, to] = edge.day < listDay ? [shiftDay(edge.day, 1), listDay] : [shiftDay(listDay, 1), edge.day];
            return day >= from && day <= to;
        });
        if (concerned.length === 0) continue;
        const received = concerned.filter((line) => {
            const got = (movesOf.get(line.itemCode!) ?? []).filter((move) => move.onDate === day && move.flow === 'IN' && !move.ticked).reduce((all, { quantity }) => all + toMillionths(quantity), ZERO);
            return got !== ZERO && got === toMillionths(line.list!.quantity!);
        });
        if (received.length * 2 >= concerned.length) {
            refusal ??= { reason: 'OPENING_READ_AS_RECEIPTS', datasetId, day, lines: received.length, of: concerned.length };
        } else {
            firstDayReceipts += received.length;
        }
    }
    return { lines: count.lines.map(({ id }) => result.get(id)!), days, firstDayReceipts, refusal };
}

/** What a run says, from its lines and the movements it read. */
export function comparisonFiguresOf(compared: Compared, moves: readonly MovementDay[], lastDay: string | null): ComparisonFigures {
    const outcomes = Object.fromEntries(COMPARISON_OUTCOMES.map((outcome) => {
        const of = compared.lines.filter((line) => line.outcome === outcome);
        const valued = of.flatMap(({ differenceValue }) => (differenceValue === null ? [] : [toMillionths(differenceValue)]));
        return [outcome, { lines: of.length, value: fromMillionths(valued.reduce((all, value) => all + value, ZERO)), withoutValue: outcome === 'NOT_COMPARED' ? 0 : of.length - valued.length }];
    })) as ComparisonFigures['outcomes'];
    const counted = <K extends string>(values: readonly K[]) => [...Map.groupBy(values, (value) => value)].map(([key, list]) => ({ key, lines: list.length })).sort((a, b) => (a.key < b.key ? -1 : 1));
    const inDays = moves.filter((move) => compared.days !== null && move.onDate >= compared.days.from && move.onDate <= compared.days.to);
    const used = inDays.filter(({ ticked, flow }) => !ticked && flow !== 'TRANSFER');
    const leftOut = inDays.filter(({ ticked }) => ticked);
    const sumOf = (values: readonly bigint[]) => values.reduce((all, value) => all + value, ZERO);
    return {
        lines: compared.lines.length,
        outcomes,
        notCompared: counted(compared.lines.flatMap(({ whyNot }) => (whyNot === null ? [] : [whyNot]))).map(({ key, lines }) => ({ why: key, lines })),
        comparedBy: counted(compared.lines.flatMap(({ comparedBy, whyNot }) => (comparedBy === null || whyNot !== null ? [] : [comparedBy]))).map(({ key, lines }) => ({ by: key, lines })),
        used: {
            lines: used.reduce((all, { lines }) => all + lines, 0),
            value: fromMillionths(sumOf(used.flatMap(({ value }) => (value === null ? [] : [abs(toMillionths(value))])))),
            withoutValue: used.filter(({ value }) => value === null).reduce((all, { lines }) => all + lines, 0),
        },
        leftOut: {
            lines: leftOut.reduce((all, { lines }) => all + lines, 0),
            quantity: fromMillionths(sumOf(leftOut.map(({ quantity }) => abs(toMillionths(quantity))))),
            value: fromMillionths(sumOf(leftOut.flatMap(({ value }) => (value === null ? [] : [abs(toMillionths(value))])))),
        },
        firstDayReceipts: compared.firstDayReceipts,
        days: compared.days,
        lastDay,
    };
}
