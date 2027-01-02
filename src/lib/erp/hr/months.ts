/**
 * Closing a month of time for payroll (Inflect Business P22.3). Pure.
 *
 * `monthBlockers` lists everything that stops an approval, and
 * `monthTimeLines` the pay codes and units an approval hands to payroll: codes
 * and figures only, never why somebody was away beyond the code itself, and
 * never a salary. The next approval of a reopened month carries the change
 * since the last one on each line, so a late adjustment reaches payroll as a
 * figure of its own.
 *
 * @module lib/erp/hr/months
 */
import type { CalendarDay } from '@/lib/working-days';
import { eachDay, isScheduledDay, versionInForce, type ContractTerms } from './contracts';
import { overtimeMinutes, shiftMinutes, type ShiftTimes } from './attendance';

export type AbsenceKind = 'PAID_LEAVE' | 'UNPAID_LEAVE' | 'SICKNESS';

/**
 * The codes payroll takes, in the order lines are written. OVERTIME is that
 * of working days alone from `OVERTIME_BY_DAY_FROM` on, and HOLIDAY then is
 * the work on a public holiday that is not overtime.
 */
export const ERP_PAY_CODES = [
    'REGULAR', 'OVERTIME', 'OVERTIME_REST_DAY', 'OVERTIME_HOLIDAY', 'NIGHT', 'HOLIDAY', 'PAID_LEAVE', 'UNPAID_LEAVE', 'SICKNESS',
] as const;
export type ErpPayCodeName = (typeof ERP_PAY_CODES)[number];
/** Every kind of overtime: together they are the hours that were worked over the agreed time. */
export const OVERTIME_PAY_CODES = ['OVERTIME', 'OVERTIME_REST_DAY', 'OVERTIME_HOLIDAY'] as const satisfies readonly ErpPayCodeName[];

/**
 * The first month whose overtime is told apart by the day it fell on (Labour
 * Code art. 262). The months of 2026 were approved and paid without it, so
 * they keep their lines and a correction compares like with like.
 */
export const OVERTIME_BY_DAY_FROM = '2027-01';

export interface MonthShift extends ShiftTimes {
    readonly workedOn: CalendarDay;
    readonly shiftStatus: 'RECORDED' | 'APPROVED' | 'VOIDED';
    readonly overtimeMinutes: number;
}

export interface MonthAbsence {
    readonly absenceKind: AbsenceKind;
    readonly absenceStatus: 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
    readonly startsOn: CalendarDay;
    readonly endsOn: CalendarDay;
}

/** One employment's month: its versions, its WORKED shifts and its absences. */
export interface MonthEmployment {
    readonly employmentId: string;
    readonly employmentNumber: string;
    readonly status: 'PREPARING' | 'READY_TO_START' | 'ACTIVE' | 'ENDED' | 'CANCELLED';
    readonly registeredStartOn: CalendarDay | null;
    readonly actualStartOn: CalendarDay | null;
    readonly endedOn: CalendarDay | null;
    readonly timeZone: string;
    readonly versions: readonly ContractTerms[];
    readonly workedShifts: readonly MonthShift[];
    readonly absences: readonly MonthAbsence[];
}

export const MONTH_BLOCKER_CODES = [
    'MONTH_NOT_OVER',
    'START_NOT_RECORDED',
    'SHIFT_NOT_APPROVED',
    'LEAVE_NOT_DECIDED',
    'SHIFT_DURING_ABSENCE',
    'DAY_UNACCOUNTED',
    /** Overtime past a limit of the Labour Code, or without what the law asks for, that nobody has answered for. It is worked and will be paid. */
    'OVERTIME_NOT_ACKNOWLEDGED',
    'OVERTIME_OTHER_MONTH_NOT_ACKNOWLEDGED',
] as const;
export type MonthBlockerCode = (typeof MONTH_BLOCKER_CODES)[number];

/**
 * What an approver should know that stops nothing: somebody whose start has
 * passed by the end of the month and who is not in it, because their hire is
 * not registered, or is and they have not been given their copy.
 */
export const MONTH_WARNING_CODES = ['HIRE_NOT_REGISTERED', 'HIRE_COPY_NOT_GIVEN'] as const;
export type MonthWarningCode = (typeof MONTH_WARNING_CODES)[number];

export interface MonthWarning {
    readonly code: MonthWarningCode;
    readonly employmentId: string;
    readonly employmentNumber: string;
    readonly day: CalendarDay;
}

export interface MonthBlocker {
    readonly code: MonthBlockerCode;
    readonly employmentId: string | null;
    readonly employmentNumber: string | null;
    readonly day: CalendarDay | null;
}

export interface MonthLine {
    readonly employmentId: string;
    readonly payCode: ErpPayCodeName;
    readonly minutes: number;
    readonly days: number;
}

export interface AdjustedMonthLine extends MonthLine {
    readonly adjustedMinutes: number;
    readonly adjustedDays: number;
}

const covers = (a: MonthAbsence, day: CalendarDay) => a.startsOn <= day && day <= a.endsOn;

/** The days of the month the person was employed on, or none. */
function employedDays(e: MonthEmployment, monthDays: readonly CalendarDay[]): CalendarDay[] {
    const start = e.actualStartOn;
    if (start === null) return [];
    return monthDays.filter((d) => d >= start && (e.endedOn === null || d <= e.endedOn));
}

/** Everything that stops the month from being approved, employment by employment. */
export function monthBlockers(
    month: { readonly startsOn: CalendarDay; readonly endsOn: CalendarDay },
    employments: readonly MonthEmployment[],
    today: CalendarDay,
): MonthBlocker[] {
    const found: MonthBlocker[] = [];
    if (today <= month.endsOn) found.push({ code: 'MONTH_NOT_OVER', employmentId: null, employmentNumber: null, day: month.endsOn });
    const monthDays = eachDay(month.startsOn, month.endsOn);
    for (const e of employments) {
        const add = (code: MonthBlockerCode, day: CalendarDay | null) =>
            found.push({ code, employmentId: e.employmentId, employmentNumber: e.employmentNumber, day });
        if (e.status === 'READY_TO_START' && e.registeredStartOn !== null && e.registeredStartOn <= month.endsOn) {
            add('START_NOT_RECORDED', e.registeredStartOn);
        }
        const shifts = e.workedShifts.filter((s) => s.shiftStatus !== 'VOIDED' && s.workedOn >= month.startsOn && s.workedOn <= month.endsOn);
        for (const s of shifts) if (s.shiftStatus === 'RECORDED') add('SHIFT_NOT_APPROVED', s.workedOn);
        for (const a of e.absences) {
            if (a.absenceStatus === 'REQUESTED' && a.startsOn <= month.endsOn && a.endsOn >= month.startsOn) {
                add('LEAVE_NOT_DECIDED', a.startsOn);
            }
        }
        const away = e.absences.filter((a) => a.absenceStatus === 'APPROVED');
        for (const s of shifts) if (away.some((a) => covers(a, s.workedOn))) add('SHIFT_DURING_ABSENCE', s.workedOn);
        for (const day of employedDays(e, monthDays)) {
            const terms = versionInForce(e.versions, day);
            if (!terms || !isScheduledDay(terms, day)) continue;
            if (shifts.some((s) => s.workedOn === day) || e.absences.some((a) => ['APPROVED', 'REQUESTED'].includes(a.absenceStatus) && covers(a, day))) continue;
            add('DAY_UNACCOUNTED', day);
        }
    }
    return found;
}

/** One employment's month as pay codes, in `ERP_PAY_CODES` order, nothing for a code with no units. */
export function monthTimeLines(
    month: { readonly startsOn: CalendarDay; readonly endsOn: CalendarDay },
    e: MonthEmployment,
): MonthLine[] {
    const totals = new Map<ErpPayCodeName, { minutes: number; days: number }>();
    const add = (code: ErpPayCodeName, minutes: number, days: number) => {
        if (minutes === 0 && days === 0) return;
        const t = totals.get(code) ?? { minutes: 0, days: 0 };
        totals.set(code, { minutes: t.minutes + minutes, days: t.days + days });
    };
    const workedDays = new Set<CalendarDay>();
    for (const s of e.workedShifts) {
        if (s.shiftStatus !== 'APPROVED' || s.workedOn < month.startsOn || s.workedOn > month.endsOn) continue;
        const m = shiftMinutes(s, s.overtimeMinutes, e.timeZone);
        // Two shifts of one day are one day worked.
        add('REGULAR', m.regular, m.regular > 0 && !workedDays.has(s.workedOn) ? 1 : 0);
        if (m.regular > 0) workedDays.add(s.workedOn);
        add('NIGHT', m.night, 0);
        const terms = month.startsOn.slice(0, 7) < OVERTIME_BY_DAY_FROM ? null : versionInForce(e.versions, s.workedOn);
        if (terms === null) {
            add('OVERTIME', m.overtime, 0);
            add('HOLIDAY', m.holiday, 0);
            continue;
        }
        const of = overtimeMinutes(s, s.overtimeMinutes, e.timeZone, terms.workDays);
        add('OVERTIME', of.workingDay, 0);
        add('OVERTIME_REST_DAY', of.restDay, 0);
        add('OVERTIME_HOLIDAY', of.holiday, 0);
        add('HOLIDAY', Math.max(0, m.holiday - of.holiday), 0);
    }
    for (const day of employedDays(e, eachDay(month.startsOn, month.endsOn))) {
        const away = e.absences.find((a) => a.absenceStatus === 'APPROVED' && covers(a, day));
        const terms = versionInForce(e.versions, day);
        if (away && terms && isScheduledDay(terms, day)) add(away.absenceKind, terms.dailyMinutes, 1);
    }
    return ERP_PAY_CODES.filter((c) => totals.has(c)).map((payCode) => ({
        employmentId: e.employmentId,
        payCode,
        ...(totals.get(payCode) as { minutes: number; days: number }),
    }));
}

/**
 * The lines of an approval, each with the change since the month's previous
 * one. A code that disappeared is kept at zero with its whole change, so
 * payroll sees what to take back.
 */
export function adjustedLines(lines: readonly MonthLine[], previous: readonly MonthLine[] | null): AdjustedMonthLine[] {
    if (previous === null) return lines.map((l) => ({ ...l, adjustedMinutes: 0, adjustedDays: 0 }));
    const key = (l: MonthLine) => `${l.employmentId}:${l.payCode}`;
    const before = new Map(previous.map((l) => [key(l), l]));
    const now = new Set(lines.map(key));
    return [
        ...lines.map((l) => ({
            ...l,
            adjustedMinutes: l.minutes - (before.get(key(l))?.minutes ?? 0),
            adjustedDays: l.days - (before.get(key(l))?.days ?? 0),
        })),
        ...previous
            .filter((l) => !now.has(key(l)) && (l.minutes > 0 || l.days > 0))
            .map((l) => ({ ...l, minutes: 0, days: 0, adjustedMinutes: 0 - l.minutes, adjustedDays: 0 - l.days })),
    ].sort((a, b) =>
        a.employmentId === b.employmentId
            ? ERP_PAY_CODES.indexOf(a.payCode) - ERP_PAY_CODES.indexOf(b.payCode)
            : a.employmentId < b.employmentId
              ? -1
              : 1,
    );
}
