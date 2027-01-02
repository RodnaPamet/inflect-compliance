/**
 * What an employee stated for their monthly tax reliefs, and what it means for
 * one month (P29). Pure and client-safe.
 *
 * ЗДДФЛ чл. 22г1 lets a parent use the reliefs for children through ONE
 * employer, on one written statement; чл. 18 gives its own relief to a person
 * with a reduced working capacity. The law names amounts and no months, so the
 * months are a reading an accountant confirms: a child counts from the month
 * of birth, and to the end of the year they turn 18, as the yearly relief does.
 *
 * Birth days are kept with the statement. A pay run freezes only how many
 * children counted.
 *
 * @module lib/erp/payroll/reliefs
 */
import type { CalendarDay } from '@/lib/working-days';
import { isServiceMonth } from './deadlines';
import type { StatedReliefs } from './types';

/** More children than one statement names. */
export const RELIEF_CHILDREN_MAX = 15;
const COMES_OF_AGE = 18;

export interface StatedChild {
    readonly bornOn: CalendarDay;
    /** A disability of 50% or more, set by a final decision. */
    readonly disabled: boolean;
}

export interface ReliefFacts {
    readonly children: readonly StatedChild[];
    /** The person's own reduced working capacity of 50% or more, and the last month of the decision; null when it has no end. */
    readonly reducedCapacity: { readonly throughPeriod: string | null } | null;
}

export const NO_RELIEFS: ReliefFacts = { children: [], reducedCapacity: null };

/** Whether a child counts in a month. */
export function childCountsIn(bornOn: CalendarDay, periodCode: string): boolean {
    return bornOn.slice(0, 7) <= periodCode && Number(bornOn.slice(0, 4)) + COMES_OF_AGE >= Number(periodCode.slice(0, 4));
}

/** What a statement comes to in one month. */
export function reliefsForMonth(facts: ReliefFacts, periodCode: string, statementId: string): StatedReliefs {
    const counted = facts.children.filter((c) => childCountsIn(c.bornOn, periodCode));
    const through = facts.reducedCapacity?.throughPeriod ?? null;
    return {
        statementId,
        children: counted.length,
        disabledChildren: counted.filter((c) => c.disabled).length,
        reducedCapacity: facts.reducedCapacity !== null && (through === null || periodCode <= through),
    };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Stored facts read back strictly; null when they are not what this file writes. */
export function parseReliefFacts(text: string): ReliefFacts | null {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        return null;
    }
    if (!isRecord(raw) || !Array.isArray(raw.children)) return null;
    const children: StatedChild[] = [];
    for (const c of raw.children as unknown[]) {
        if (!isRecord(c) || typeof c.bornOn !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(c.bornOn) || typeof c.disabled !== 'boolean') return null;
        children.push({ bornOn: c.bornOn, disabled: c.disabled });
    }
    const own = raw.reducedCapacity;
    if (own === null) return { children, reducedCapacity: null };
    if (!isRecord(own) || (own.throughPeriod !== null && !isServiceMonth(own.throughPeriod))) return null;
    return { children, reducedCapacity: { throughPeriod: own.throughPeriod as string | null } };
}
