/**
 * A workspace's financial year end (#6017, ISA 402): the month and day of the
 * last day of its financial year, stored on `Tenant`.
 *
 * Client-safe (no server imports): the admin setting and the vendor page read
 * the same rule the server writes and judges with.
 *
 * A day must exist in every year, so 29 February is refused: the year end is
 * then the same date every year, and the CHECK
 * `Tenant_financial_year_end_valid` holds the same rule in the database.
 */

export interface FinancialYearEnd {
    /** 1-12. */
    month: number;
    /** 1 to the month's last day (28 for February). */
    day: number;
}

/** The last day of each month in every year (no 29 February). */
export const FINANCIAL_YEAR_END_MAX_DAY: readonly number[] = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export function isValidFinancialYearEnd(month: number, day: number): boolean {
    if (!Number.isInteger(month) || !Number.isInteger(day)) return false;
    if (month < 1 || month > 12) return false;
    return day >= 1 && day <= FINANCIAL_YEAR_END_MAX_DAY[month - 1];
}

/** The stored pair as a year end, or null when it is not (fully) set. */
export function financialYearEndOf(
    month: number | null | undefined,
    day: number | null | undefined,
): FinancialYearEnd | null {
    if (month == null || day == null) return null;
    return isValidFinancialYearEnd(month, day) ? { month, day } : null;
}

function utcDay(year: number, month: number, day: number): Date {
    return new Date(Date.UTC(year, month - 1, day));
}

/**
 * The most recent financial year end on or before `now` (UTC dates): the end
 * of the last COMPLETED financial year, which is the one an auditor audits.
 */
export function latestCompletedYearEnd(fye: FinancialYearEnd, now: Date): Date {
    const today = utcDay(now.getUTCFullYear(), now.getUTCMonth() + 1, now.getUTCDate());
    const thisYear = utcDay(today.getUTCFullYear(), fye.month, fye.day);
    return thisYear.getTime() <= today.getTime() ? thisYear : utcDay(today.getUTCFullYear() - 1, fye.month, fye.day);
}

/** The first day of the financial year that ends on `yearEnd`. */
export function financialYearStart(yearEnd: Date): Date {
    const start = utcDay(yearEnd.getUTCFullYear() - 1, yearEnd.getUTCMonth() + 1, yearEnd.getUTCDate());
    return new Date(start.getTime() + 86_400_000);
}
