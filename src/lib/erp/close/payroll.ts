/**
 * What the approved pay runs of a month say beside the ledger (Inflect
 * Business P23): one figure per liability and account, from totals alone. No
 * person, name or head count goes in, so none can come out.
 *
 * One run of too few people withholds every amount of the month, not only its
 * own: a total less the runs that are shown would say what the small one holds.
 * Whether each figure matches is still said. Pure.
 *
 * @module lib/erp/close/payroll
 */
import { PAYROLL_LIABILITIES, type PayrollLiability } from '@/lib/erp/payroll/types';
import type { PayrollPostingRole } from '@/lib/erp/payroll/posting';
import type { CloseFigure } from './contract';
import { closeFigure } from './readings';

/** An account code for each part. A map set before January 2027 has none for the tax on food vouchers, and its runs withhold none. */
export type PayrollAccountCodes = Readonly<Record<Exclude<PayrollPostingRole, 'VOUCHER_TAX'>, string>> & { readonly VOUCHER_TAX?: string };

/** An approved run accrued in the month, as the figures use it. */
export interface PayrollRunOwed {
    /** The account code of each part, from the map the run was approved with; null when it has none. */
    readonly accounts: PayrollAccountCodes | null;
    readonly obligations: ReadonlyArray<{ readonly liability: PayrollLiability; readonly employerMinor: number; readonly employeeMinor: number }>;
}

/** Several liabilities kept on one account are compared together: the ledger holds them so. */
export const PAYROLL_FIGURE_SEVERAL = 'PAYROLL_SEVERAL';
/** A payroll account the month's payroll journals moved and no run accounts for. */
export const PAYROLL_FIGURE_OTHER = 'PAYROLL_OTHER';
export const payrollFigureOf = (liability: PayrollLiability) => `PAYROLL_${liability}` as const;

const ZERO = BigInt(0);

interface Row {
    readonly accountCode: string | undefined;
    readonly liabilities: Set<PayrollLiability>;
}

/**
 * `booked` is what the month's payroll journals moved per account, a debit
 * positive; `payrollAccounts` are the book's payroll control accounts.
 */
export function payrollFigures(
    currency: string, runs: readonly PayrollRunOwed[], booked: ReadonlyMap<string, bigint>, payrollAccounts: ReadonlySet<string>,
): CloseFigure[] {
    const owed = new Map<string, bigint>();
    const rows = new Map<string, Row>();
    const mapped = new Set<string>();
    const add = (key: string, minor: bigint) => owed.set(key, (owed.get(key) ?? ZERO) + minor);
    for (const run of runs) {
        for (const code of Object.values(run.accounts ?? {})) mapped.add(code);
        for (const o of run.obligations) {
            // A run without a map names no account: its liability stands alone and the ledger holds none of it.
            const accountCode = run.accounts?.[o.liability];
            const key = accountCode ?? `:${o.liability}`;
            const row = rows.get(key) ?? { accountCode, liabilities: new Set<PayrollLiability>() };
            row.liabilities.add(o.liability);
            rows.set(key, row);
            add(key, BigInt(0 - o.employerMinor - o.employeeMinor));
            if (run.accounts) {
                // The expenses count too: a chart may keep one on a liability's own account.
                add(run.accounts.WAGES_EXPENSE, BigInt(o.employeeMinor));
                add(run.accounts.EMPLOYER_CONTRIBUTIONS_EXPENSE, BigInt(o.employerMinor));
            }
        }
    }
    const place = (row: Row) => Math.min(...[...row.liabilities].map((l) => PAYROLL_LIABILITIES.indexOf(l)));
    const figures = [...rows].sort(([a, x], [b, y]) => place(x) - place(y) || (a < b ? -1 : 1)).map(([key, row]) => {
        const [only, ...more] = [...row.liabilities];
        const code = more.length > 0 ? PAYROLL_FIGURE_SEVERAL : payrollFigureOf(only);
        return closeFigure(code, currency, (row.accountCode && booked.get(row.accountCode)) || ZERO, owed.get(key) ?? ZERO, row.accountCode);
    });
    const other = [...booked].filter(([code, minor]) => minor !== ZERO && payrollAccounts.has(code) && !mapped.has(code)).sort(([a], [b]) => (a < b ? -1 : 1));
    return [...figures, ...other.map(([code, minor]) => closeFigure(PAYROLL_FIGURE_OTHER, currency, minor, ZERO, code))];
}
