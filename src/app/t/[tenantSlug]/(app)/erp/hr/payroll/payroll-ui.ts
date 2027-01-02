/**
 * What the payroll screens share (Inflect Business P23): paths, badges, how an
 * amount, a rate and an hour read, and the closed lists a form offers. Pure.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import { ledgerAmountText } from '@/lib/erp/ledger-ui';
import { minorAsText } from '@/lib/erp/ledger';
import { formatMonthYear } from '@inflect/ui/lib/format-date';
import type { PayComponentKind } from '@/lib/erp/payroll/types';
import type { SalaryInstructionWithdrawalCode } from '@/app-layer/usecases/erp/hr/payroll/instructions';
import type { PayRunSummary } from '@/app-layer/usecases/erp/hr/payroll/run-views';

export type PayrollTranslate = (key: string, values?: Record<string, unknown>) => string;
export type PayRunStatus = PayRunSummary['status'];

export const PAYROLL_PATH = '/erp/hr/payroll';
export const PAYROLL_CURRENCY = 'EUR';
export const PAY_RUN_PAGE_SIZE = 50;

export const PAY_RUN_STATUSES = ['PREPARED', 'SUBMITTED', 'APPROVED', 'DISCARDED'] as const satisfies readonly PayRunStatus[];
export const PAY_RUN_STATUS_VARIANT: Readonly<Record<PayRunStatus, StatusBadgeVariant>> = {
    PREPARED: 'info',
    SUBMITTED: 'warning',
    APPROVED: 'success',
    DISCARDED: 'neutral',
};

/** Why a run is set aside. The server holds the same list and asks for a note with the last. */
export const DISCARD_CODES = ['SOURCE_CHANGED', 'SOURCE_WRONG', 'DATES_WRONG', 'RESULT_REFUSED', 'OTHER'] as const;

/** Why a payment is taken off the list. The server holds the same list. */
export const WITHDRAWAL_CODES = ['WRONG_ACCOUNT', 'WRONG_AMOUNT', 'OTHER_SPECIALIST'] as const satisfies readonly SalaryInstructionWithdrawalCode[];

export const PAY_COMPONENT_KIND_ORDER = [
    'PERMANENT_ALLOWANCE',
    'BONUS',
    'TAXABLE_BENEFIT',
    'TAX_ONLY_BENEFIT',
    'FOOD_VOUCHER',
    'EXEMPT_ALLOWANCE',
    'NET_DEDUCTION',
    'TAX_RELIEF',
    'INSURABLE_ELSEWHERE',
] as const satisfies readonly PayComponentKind[];

export const payRunPath = (runId: string): string => `${PAYROLL_PATH}/runs/${runId}`;

export function payRunListPath(bookId: string, filter: { status?: string | null; period?: string | null }): string {
    const q = new URLSearchParams({ bookId, pageSize: String(PAY_RUN_PAGE_SIZE) });
    if ((PAY_RUN_STATUSES as readonly string[]).includes(filter.status ?? '')) q.set('status', String(filter.status));
    if (isMonthText(filter.period)) q.set('periodCode', String(filter.period));
    return `${PAYROLL_PATH}/runs?${q.toString()}`;
}

export const isMonthText = (raw: string | null | undefined): boolean => /^20\d\d-(0[1-9]|1[0-2])$/.test(raw ?? '');

/** A month inside a sentence. Bulgarian writes it in lower case there, and its "г." never starts a line. */
export const monthInText = (month: string): string =>
    formatMonthYear(`${month}-01`)
        .replace(/^[А-Я]/, (first) => first.toLowerCase())
        .replace(/ г\.$/, '\u00a0г.');

/** An amount in cents, in the reader's locale; payroll is in euro. A zero is a figure here, not a dash. */
export function payAmountText(minor: number, locale: string, currency: string = PAYROLL_CURRENCY): string {
    if (minor === 0) return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(0);
    // The word joiner keeps a minus on the line of its amount.
    return ledgerAmountText(minorAsText(minor), currency, locale).replace(/^-/, '-\u2060');
}

/** A difference, always with its sign. */
export function payDifferenceText(minor: number, locale: string): string {
    return minor > 0 ? `+${payAmountText(minor, locale)}` : payAmountText(minor, locale);
}

/** A rate kept in hundredths of a percent. */
export function rateText(bp: number, locale: string): string {
    return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 2 }).format(bp / 10_000);
}

/** The night supplement, kept in thousandths of a cent an hour. */
export function nightRateText(milli: number, locale: string): string {
    return new Intl.NumberFormat(locale, { style: 'currency', currency: PAYROLL_CURRENCY, maximumFractionDigits: 5 }).format(milli / 100_000);
}

/** Decimal text as whole units of the last kept digit, or null when it does not read as such a number. */
export function decimalUnits(text: string, digits: number): number | null {
    const clean = text.trim().replace(',', '.');
    if (!new RegExp(`^\\d{1,7}(\\.\\d{1,${digits}})?$`).test(clean)) return null;
    const [whole, rest = ''] = clean.split('.');
    return Number(whole + rest.padEnd(digits, '0'));
}

/** Kept units as plain decimal text for a form field. */
export function unitsAsText(units: number, digits: number): string {
    const s = String(units).padStart(digits + 1, '0');
    const rest = s.slice(-digits).replace(/0+$/, '');
    return rest ? `${s.slice(0, -digits)}.${rest}` : s.slice(0, -digits);
}

/** The months a filter offers: this one and the seventeen before it. */
export function recentMonths(thisMonth: string, count = 18): string[] {
    const [y, m] = thisMonth.split('-').map(Number);
    return Array.from({ length: count }, (_, i) => new Date(Date.UTC(y, m - 1 - i, 1)).toISOString().slice(0, 7));
}
