/**
 * The arithmetic of the module's weekly numbers (Islestone module 9.1): which week is
 * counted, and how far a forecast was off. Pure.
 */
import type { BacktestSizeResult } from './forecast/backtest';
import { epochDayToDate, isoWeekday, todayIn, type EpochDay } from './schedule/calendar';

/** A whole week, Monday to Sunday: its days, and in UTC the instants `[from, to)` they span. */
export interface CountedWeek {
    monday: EpochDay;
    sunday: EpochDay;
    from: Date;
    to: Date;
}

/**
 * The last whole week before `now`, in UTC. One week for the whole deployment, so the
 * workspaces' numbers can be added up; a workspace far from UTC has its Sunday evening
 * counted a week later.
 */
export function lastWholeWeek(now: Date): CountedWeek {
    const today = todayIn('UTC', now);
    const monday = today - (isoWeekday(today) - 1) - 7;
    return { monday, sunday: monday + 6, from: epochDayToDate(monday), to: epochDayToDate(monday + 7) };
}

/**
 * How many calendar days each forecast was off, early or late alike: of the back-test's
 * weekly forecasts, those whose answer came in the week, the day it happened against the
 * day the forecast called as likely as not. A forecast that was refused, or that said only
 * "more than two years", named no day and is left out.
 */
export function forecastMisses(trace: BacktestSizeResult['trace'], week: Pick<CountedWeek, 'monday' | 'sunday'>): number[] {
    const days: number[] = [];
    for (const { likely, actual } of trace) {
        if (actual === null || actual < week.monday || actual > week.sunday) continue;
        if (likely === null || likely.p50.beyond) continue;
        days.push(Math.abs(actual - likely.p50.day));
    }
    return days;
}

/** The middle one, or halfway between the middle two; null of nothing. One wild miss does not move it, as it would an average. */
export function medianOf(values: readonly number[]): number | null {
    if (values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}
