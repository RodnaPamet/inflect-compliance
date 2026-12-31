/**
 * Reading an employment's contract versions (Inflect Business P22.1). Pure.
 *
 * A version is written once. An AMENDMENT holds from its effective day; a
 * CORRECTION replaces what one earlier version said, and that version is then
 * out of force everywhere. The version in force on a day is the live one with
 * the latest effective day on or before it; of two from the same day, the
 * later revision.
 *
 * @module lib/erp/hr/contracts
 */
import { addCalendarDays, bulgarianHolidays, type CalendarDay } from '@/lib/working-days';

/** What the time and leave rules need of a version. */
export interface ContractTerms {
    readonly id: string;
    readonly revision: number;
    readonly changeKind: 'INITIAL' | 'AMENDMENT' | 'CORRECTION';
    readonly correctsVersionId: string | null;
    readonly effectiveFrom: CalendarDay;
    readonly termEndsOn: CalendarDay | null;
    /** ISO week days worked, 1 (Monday) to 7. */
    readonly workDays: readonly number[];
    readonly dailyMinutes: number;
    readonly startMinute: number;
    readonly breakMinutes: number;
    readonly annualLeaveDays: number;
}

/** The versions no correction replaced, by effective day then revision. */
export function liveVersions<T extends ContractTerms>(versions: readonly T[]): T[] {
    const corrected = new Set(versions.map((v) => v.correctsVersionId).filter((id): id is string => id !== null));
    return versions
        .filter((v) => !corrected.has(v.id))
        .sort((a, b) => (a.effectiveFrom === b.effectiveFrom ? a.revision - b.revision : a.effectiveFrom < b.effectiveFrom ? -1 : 1));
}

/** The version in force on a day, or null before the first. */
export function versionInForce<T extends ContractTerms>(versions: readonly T[], day: CalendarDay): T | null {
    let found: T | null = null;
    for (const v of liveVersions(versions)) if (v.effectiveFrom <= day) found = v;
    return found;
}

/** ISO week day, 1 (Monday) to 7 (Sunday). */
export function isoWeekDay(day: CalendarDay): number {
    return new Date(`${day}T00:00:00Z`).getUTCDay() || 7;
}

/** Whether a day is a public holiday, or the working day one is carried to. */
export function isPublicHoliday(day: CalendarDay): boolean {
    return bulgarianHolidays(Number(day.slice(0, 4))).has(day);
}

/** Whether the contract has the person work on a day: its week days, less public holidays. */
export function isScheduledDay(terms: ContractTerms, day: CalendarDay): boolean {
    return terms.workDays.includes(isoWeekDay(day)) && !isPublicHoliday(day);
}

/** Every day from `from` to `to`, both included. */
export function eachDay(from: CalendarDay, to: CalendarDay): CalendarDay[] {
    const days: CalendarDay[] = [];
    for (let d = from; d <= to; d = addCalendarDays(d, 1)) days.push(d);
    return days;
}

/** The days a span takes from the schedule in force on each of them. */
export function scheduledDaysIn(versions: readonly ContractTerms[], from: CalendarDay, to: CalendarDay): number {
    return eachDay(from, to).filter((d) => {
        const v = versionInForce(versions, d);
        return v !== null && isScheduledDay(v, d);
    }).length;
}
