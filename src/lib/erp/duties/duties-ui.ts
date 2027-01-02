/**
 * How the deadlines page reads a duty (Inflect Business P30.3). Client-safe.
 *
 * @module lib/erp/duties/duties-ui
 */
import type { getErpDeadlines, getErpDutyHistory } from '@/app-layer/usecases/erp/duties';
import type { Wire } from '@/lib/erp/ledger-ui';
import { addCalendarDays } from '@/lib/working-days';
import { coveringYear, DUTY_AUTHORITIES, DUTY_FIRST_YEAR, DUTY_LAST_YEAR, type DutyCode } from './catalogue';

export type DeadlinesWire = Wire<Awaited<ReturnType<typeof getErpDeadlines>>>;
export type DutyRowWire = DeadlinesWire['rows'][number];
export type DutyHistoryWire = Wire<Awaited<ReturnType<typeof getErpDutyHistory>>>;

export const DEADLINES_PATH = '/erp/deadlines';
export const DUTY_RECORDS_PATH = '/erp/deadlines/records';
export const DUTY_TASKS_PATH = '/erp/deadlines/tasks';
export const deadlinesPath = (bookId: string, year: string) => `${DEADLINES_PATH}?${new URLSearchParams({ bookId, year })}`;
export const dutyHistoryPath = (bookId: string, dutyCode: string, period: string) => `${DUTY_RECORDS_PATH}?${new URLSearchParams({ bookId, dutyCode, period })}`;

export { DUTY_AUTHORITIES };

/** What the page says of a duty, in the order somebody should look at it. */
export const DUTY_SHOWN = ['OVERDUE', 'DUE_SOON', 'UNANSWERED', 'OWED', 'UNDECIDED', 'CONDITIONAL', 'KEPT_ELSEWHERE', 'DONE', 'NOT_OWED'] as const;
export type DutyShown = (typeof DUTY_SHOWN)[number];
export const DUTY_SHOWN_VARIANT: Record<DutyShown, 'error' | 'warning' | 'info' | 'neutral' | 'success'> = {
    OVERDUE: 'error', DUE_SOON: 'warning', UNANSWERED: 'warning', OWED: 'info', UNDECIDED: 'warning', CONDITIONAL: 'neutral', KEPT_ELSEWHERE: 'neutral', DONE: 'success', NOT_OWED: 'neutral',
};
const SOON_DAYS = 7;

/**
 * A day that has passed with nothing recorded is OVERDUE when the duty is
 * owed, and UNANSWERED when nobody has said whether it was: it is never
 * taken for done.
 */
export function dutyShown(row: Pick<DutyRowWire, 'standing' | 'position' | 'overdue' | 'dueDay'>, today: string): DutyShown {
    if (row.standing !== 'OPEN') return row.standing;
    if (row.overdue) return 'OVERDUE';
    if (row.position !== 'OWED') return row.dueDay < today ? 'UNANSWERED' : row.position;
    return row.dueDay <= addCalendarDays(today, SOON_DAYS) ? 'DUE_SOON' : 'OWED';
}

/** What is still ahead, or passed and not answered. */
export function isComing(row: DutyRowWire, today: string): boolean {
    return row.dueDay >= today || row.standing === 'OPEN';
}

export const dutyKey = (row: Pick<DutyRowWire, 'code' | 'period'>) => `${row.code}|${row.period}`;

/** Where ERP keeps the state of a duty it keeps itself. */
export const KEEPER_PAGE = {
    TAX: '/erp/tax', FILINGS: '/erp/filings', STATEMENTS: '/erp/financial-statements', YEAR_END: '/erp/year-end', PAYROLL: '/erp/hr/payroll', BENEFITS: '/erp/hr/benefits', EMPLOYMENT: '/erp/hr',
} as const satisfies Record<NonNullable<DutyRowWire['keeper']>, string>;

export function deadlineYears(today: string): string[] {
    const now = Number(today.slice(0, 4));
    return [now - 1, now, now + 1].filter((y) => y >= DUTY_FIRST_YEAR && y <= DUTY_LAST_YEAR).map(String);
}

export function deadlineYearOf(asked: string | null, today: string): string {
    const years = deadlineYears(today);
    return asked && years.includes(asked) ? asked : years.find((y) => y === today.slice(0, 4)) ?? years[0] ?? String(DUTY_FIRST_YEAR);
}

/** The year a "not owed" may be said for at once, when the duty comes more than once a year. */
export const wholeYearOf = (row: Pick<DutyRowWire, 'code' | 'period'>): string | null => coveringYear(row.code as DutyCode, row.period);

/** `2027-Q1`, `2027-01`, `2027` or a day, as a reader writes them. */
export function dutyPeriodText(period: string, locale: string, t: (key: string, values?: Record<string, unknown>) => string, formatDay: (day: string) => string): string {
    const quarter = /^(\d{4})-Q([1-4])$/.exec(period);
    if (quarter) return t('erp.deadlines.quarter', { quarter: quarter[2], year: quarter[1] });
    if (/^\d{4}$/.test(period)) return period;
    if (period.length === 10) return formatDay(period);
    const text = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${period}-01T00:00:00Z`)).replace(/ г\.$/, '\u00a0г.');
    return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
}
