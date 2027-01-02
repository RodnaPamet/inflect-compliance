/**
 * When the Employment Register (ЕЕТЗ) must hear of an employment event
 * (Inflect Business P22.2). Pure: every caller passes its days.
 *
 * The rules this build follows, read from НАП's guide for the register of
 * electronic employment records in force since 1 June 2025. They replaced the
 * older чл. 62 notification, whose rules are not used here:
 *
 * - a contract: within 3 days of its conclusion, and in any case before the
 *   person starts work (`startBlocker` in `submissions.ts` holds the second half);
 * - an amendment: within 3 days;
 * - a termination: within 7 days of the day the employment ended;
 * - a refused record: answered within 3 days of the protocol;
 * - a garnishment received or lifted: within 3 days; a compensation under
 *   чл. 222, ал. 2 or 3 КТ paid, or a court's decision in force: within 7
 *   (P32.2). None opens an event of its own: each is stated in a correcting
 *   record of one the register holds.
 *
 * Days are calendar days counted from the day after the event. A last day
 * that is not a working day moves to the next working day.
 *
 * @module lib/erp/hr/deadlines
 */
import { addCalendarDays, isWorkingDay, type CalendarDay } from '@/lib/working-days';

export type EmploymentEventKind = 'HIRE' | 'AMENDMENT' | 'TERMINATION';

/** The rule set a deadline was computed under. */
export const EMPLOYMENT_REGISTER_RULES = 'BG_EETZ_2025/1';

/** The first day the register covers. An older event is filed elsewhere. */
export const EMPLOYMENT_REGISTER_SINCE: CalendarDay = '2025-06-01';

export const REGISTER_DEADLINE_DAYS: Readonly<Record<EmploymentEventKind, number>> = {
    HIRE: 3,
    AMENDMENT: 3,
    TERMINATION: 7,
};

/** What makes a filed record say something new without the contract changing. */
export const REGISTER_FACT_DAYS = { GARNISHMENT_RECEIVED: 3, GARNISHMENT_LIFTED: 3, COMPENSATION_PAID: 7, COURT_DECISION: 7 } as const;
export type RegisterFactKind = keyof typeof REGISTER_FACT_DAYS;
export const REGISTER_FACT_KINDS = Object.keys(REGISTER_FACT_DAYS) as RegisterFactKind[];

/** Days to answer a refused record, from the day of its protocol. */
export const REMEDIATION_DEADLINE_DAYS = 3;

/** The first working day on or after `day`. */
export function nextWorkingDay(day: CalendarDay): CalendarDay {
    let d = day;
    while (!isWorkingDay(d)) d = addCalendarDays(d, 1);
    return d;
}

/**
 * The day an event's clock counts from: a contract or an amendment from the day
 * it was concluded, a termination from the last day of the employment, not from
 * the day notice was given (Payroll.md: ended 15 July, due 22 July).
 */
export function registerClockStartsOn(kind: EmploymentEventKind, event: { readonly occurredOn: CalendarDay; readonly effectiveOn: CalendarDay }): CalendarDay {
    return kind === 'TERMINATION' ? event.effectiveOn : event.occurredOn;
}

/** The last day to submit a record whose clock counts from `from`. */
export function registerDeadline(kind: EmploymentEventKind, from: CalendarDay): CalendarDay {
    return nextWorkingDay(addCalendarDays(from, REGISTER_DEADLINE_DAYS[kind]));
}

/** The last day to file a fact of `on`. */
export function registerFactDeadline(kind: RegisterFactKind, on: CalendarDay): CalendarDay {
    return nextWorkingDay(addCalendarDays(on, REGISTER_FACT_DAYS[kind]));
}

/** The last day to answer a refusal whose protocol is dated `protocolOn`. */
export function remediationDeadline(protocolOn: CalendarDay): CalendarDay {
    return nextWorkingDay(addCalendarDays(protocolOn, REMEDIATION_DEADLINE_DAYS));
}

export type DeadlineState = 'ON_TIME' | 'DUE_SOON' | 'LATE';

/** Where a deadline stands on a day: due soon from the day before. */
export function deadlineState(submitBy: CalendarDay, today: CalendarDay): DeadlineState {
    if (today > submitBy) return 'LATE';
    return addCalendarDays(today, 1) >= submitBy ? 'DUE_SOON' : 'ON_TIME';
}
