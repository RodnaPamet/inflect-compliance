/**
 * What is left to declare for a month (Inflect Business P24.1). Pure.
 *
 * It compares what the approved payroll says now with everything the authority
 * ACCEPTED, record by record and column by column, and plans only the
 * difference. A record accepted as it should be is never filed again, whatever
 * became of the rest of its file. A record refused, or in a file refused as a
 * whole, was never accepted, so it is filed again under the same code.
 *
 * Declaration 6 has no negative amounts and no deletion: more is a new column
 * with the difference, less replaces the newest column's amounts in full.
 *
 * @module lib/erp/declarations/plan
 */
import { canonicalJson } from '@/lib/canonical-json';
import type { CalendarDay } from '@/lib/working-days';
import {
    D6_FIELDS, ZERO_D6,
    type D1Record, type D6Amounts, type D6Column, type D6ColumnKey, type DeclarationFindingCode, type RecordCode,
} from './contract';
import { keyOf } from './record';

export interface PlannedRecord {
    readonly employmentId: string;
    readonly recordCode: RecordCode;
    readonly record: D1Record;
}
export interface FiledRecord extends PlannedRecord {
    readonly accepted: boolean;
}

const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);

/**
 * Each person's records as the authority holds them, one for each key: a wrong
 * identifier stands beside the right one until its own deletion is taken.
 * `filed` is in the order it was filed.
 */
export function acceptedRecords(filed: readonly FiledRecord[]): Map<string, readonly D1Record[]> {
    const held = new Map<string, readonly D1Record[]>();
    for (const f of filed) {
        if (!f.accepted) continue;
        const others = (held.get(f.employmentId) ?? []).filter((r) => !same(keyOf(r), keyOf(f.record)));
        const now = f.recordCode === 'DELETION' ? others : [...others, f.record];
        if (now.length > 0) held.set(f.employmentId, now);
        else held.delete(f.employmentId);
    }
    return held;
}

/** The records still to file, by employment. */
export function planRecords(desired: ReadonlyMap<string, D1Record>, accepted: ReadonlyMap<string, readonly D1Record[]>): PlannedRecord[] {
    const planned: PlannedRecord[] = [];
    const add = (employmentId: string, recordCode: RecordCode, record: D1Record) => planned.push({ employmentId, recordCode, record });
    for (const employmentId of [...new Set([...accepted.keys(), ...desired.keys()])].sort()) {
        const [want, held] = [desired.get(employmentId), accepted.get(employmentId) ?? []];
        const current = want && held.find((r) => same(keyOf(want), keyOf(r)));
        // One deletion of a person in a declaration. A second wrong key waits for the next one.
        const wrong = held.find((r) => r !== current);
        if (wrong) add(employmentId, 'DELETION', wrong);
        if (!want) continue;
        if (!current) add(employmentId, 'INITIAL', want);
        else if (!same(want, current)) add(employmentId, 'CORRECTION', want);
    }
    return planned;
}

export const addD6 = (a: D6Amounts, b: D6Amounts): D6Amounts => mapD6((f) => a[f] + b[f]);
export const subtractD6 = (a: D6Amounts, b: D6Amounts): D6Amounts => mapD6((f) => a[f] - b[f]);
export const isZeroD6 = (a: D6Amounts): boolean => D6_FIELDS.every((f) => a[f] === 0);
export const sumD6 = (all: readonly D6Amounts[]): D6Amounts => all.reduce(addD6, ZERO_D6);
function mapD6(of: (field: keyof D6Amounts) => number): D6Amounts {
    return Object.fromEntries(D6_FIELDS.map((f) => [f, of(f)])) as unknown as D6Amounts;
}

const keyText = (k: D6ColumnKey) => `${k.columnMonth} ${k.paymentCode} ${k.columnDay}`;

/** A column as the authority holds it, and in how many parts it was declared. */
export interface HeldColumn extends D6ColumnKey {
    readonly amounts: D6Amounts;
    readonly parts: number;
}

/** What the authority holds, oldest first. More of the same column adds to it; a correction replaces it whole. */
export function acceptedColumns(filed: ReadonlyArray<D6Column & { readonly accepted: boolean }>): HeldColumn[] {
    const held = new Map<string, HeldColumn>();
    for (const f of filed) {
        if (!f.accepted) continue;
        const before = f.columnCode === 'CORRECTION' ? undefined : held.get(keyText(f));
        held.set(keyText(f), {
            columnMonth: f.columnMonth, paymentCode: f.paymentCode, columnDay: f.columnDay,
            amounts: before ? addD6(before.amounts, f.amounts) : f.amounts, parts: (before?.parts ?? 0) + 1,
        });
    }
    return [...held.values()];
}

export type ColumnPlan = { readonly columns: readonly D6Column[]; readonly problem: DeclarationFindingCode | null };
/** The most columns one form 6 holds. */
export const D6_COLUMNS_MAX = 4;

/** The columns that take the authority from what it holds to what is owed. `next` names a new column. */
export function planColumns(owed: D6Amounts, held: readonly HeldColumn[], next: D6ColumnKey): ColumnPlan {
    if (D6_FIELDS.some((f) => owed[f] < 0)) return { columns: [], problem: 'NEGATIVE_AMOUNT' };
    const change = subtractD6(owed, sumD6(held.map((c) => c.amounts)));
    const more = mapD6((f) => Math.max(0, change[f]));
    let less = mapD6((f) => Math.max(0, -change[f]));
    const columns: D6Column[] = [];
    let problem: DeclarationFindingCode | null = null;
    // Less is taken from the newest column, then from the one before it.
    for (const c of [...held].reverse()) {
        const taken = mapD6((f) => Math.min(less[f], c.amounts[f]));
        if (isZeroD6(taken)) continue;
        // A correction names one column. Which of two the authority would replace, nobody here can say.
        if (c.parts > 1) problem = 'COLUMN_STATED_TWICE';
        columns.push({ columnMonth: c.columnMonth, paymentCode: c.paymentCode, columnDay: c.columnDay, columnCode: 'CORRECTION', amounts: subtractD6(c.amounts, taken) });
        less = subtractD6(less, taken);
    }
    if (!isZeroD6(more)) columns.push({ ...next, columnCode: 'REGULAR', amounts: more });
    return { columns, problem: problem ?? (columns.length > D6_COLUMNS_MAX ? 'TOO_MANY_COLUMNS' : null) };
}

/** The earliest day among the columns being lowered, or null when none is. */
export function earliestCorrectedDay(columns: readonly D6Column[]): CalendarDay | null {
    return columns.filter((c) => c.columnCode === 'CORRECTION').map((c) => c.columnDay).sort()[0] ?? null;
}
