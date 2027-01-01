/**
 * A pay run as liabilities and as a journal (Inflect Business P23.3). Pure.
 *
 * Both are made from the run's TOTALS alone. The ledger is read by people who
 * may not see pay, so no line and no memo names a person, a head count or a
 * payslip.
 *
 * Benefits in kind are not posted: the bill that bought them booked their
 * cost. A correction posts its difference, so a side that went down swaps from
 * credit to debit, and a correction that changes nothing posts nothing.
 *
 * @module lib/erp/payroll/posting
 */
import type { PayAmounts } from './delta';
import { PAYROLL_LIABILITIES, type PayrollFund, type PayrollLiability } from './types';

const FUND_LIABILITY: Readonly<Record<PayrollFund, PayrollLiability>> = {
    PENSIONS: 'STATE_INSURANCE',
    SICKNESS_MATERNITY: 'STATE_INSURANCE',
    UNEMPLOYMENT: 'STATE_INSURANCE',
    WORK_ACCIDENT: 'STATE_INSURANCE',
    UNIVERSAL_PENSION: 'SUPPLEMENTARY_PENSION',
    PROFESSIONAL_PENSION: 'PROFESSIONAL_PENSION',
    HEALTH: 'HEALTH_INSURANCE',
};

/** The document type a pay run's journal is posted under; its source is the run. */
export const PAY_RUN_DOCUMENT_TYPE = 'PAY_RUN';

/** The liability a fund's contributions are paid under. */
export function liabilityOfFund(fund: PayrollFund): PayrollLiability {
    return FUND_LIABILITY[fund];
}

export interface LiabilityAmount {
    readonly liability: PayrollLiability;
    /** What the employer owes on top of pay. */
    readonly employerMinor: number;
    /** What comes out of gross pay: all of it, net pay included, adds up to cash gross. */
    readonly employeeMinor: number;
    readonly amountMinor: number;
}

/**
 * Every liability of a run, in a fixed order, the zero ones included. The tax
 * on food vouchers is one only of a run whose rules have it.
 */
export function runLiabilities(run: PayAmounts): LiabilityAmount[] {
    return PAYROLL_LIABILITIES.filter((l) => l !== 'VOUCHER_TAX' || run.totals.voucherTaxMinor !== undefined).map((liability) => {
        const funds = run.funds.filter((f) => FUND_LIABILITY[f.fund] === liability);
        const employerMinor = funds.reduce((n, f) => n + f.employerMinor, 0);
        const withheld = {
            NET_PAY: run.totals.netPayMinor, INCOME_TAX: run.totals.incomeTaxMinor, NET_DEDUCTIONS: run.totals.netDeductionsMinor,
            VOUCHER_TAX: run.totals.voucherTaxMinor ?? 0,
        };
        const employeeMinor =
            liability === 'NET_PAY' || liability === 'INCOME_TAX' || liability === 'NET_DEDUCTIONS' || liability === 'VOUCHER_TAX'
                ? withheld[liability]
                : funds.reduce((n, f) => n + f.employeeMinor, 0);
        return { liability, employerMinor, employeeMinor, amountMinor: employerMinor + employeeMinor };
    });
}

/** The accounts a posting map names: two expenses and one per liability. */
export const PAYROLL_POSTING_ROLES = ['WAGES_EXPENSE', 'EMPLOYER_CONTRIBUTIONS_EXPENSE', ...PAYROLL_LIABILITIES] as const;
export type PayrollPostingRole = (typeof PAYROLL_POSTING_ROLES)[number];

const MEMO: Readonly<Record<PayrollPostingRole, string>> = {
    WAGES_EXPENSE: 'gross pay',
    EMPLOYER_CONTRIBUTIONS_EXPENSE: 'employer contributions',
    NET_PAY: 'net pay payable',
    INCOME_TAX: 'income tax withheld',
    STATE_INSURANCE: 'state social insurance',
    SUPPLEMENTARY_PENSION: 'universal pension fund',
    PROFESSIONAL_PENSION: 'professional pension fund',
    HEALTH_INSURANCE: 'health insurance',
    NET_DEDUCTIONS: 'deductions owed to others',
    VOUCHER_TAX: 'tax on food vouchers withheld',
};

export interface PayrollJournalLine {
    readonly role: PayrollPostingRole;
    readonly debitMinor: number;
    readonly creditMinor: number;
    readonly memo: string;
}

/** The journal of a run or a correction. Empty when every amount is zero. */
export function planPayrollJournal(run: PayAmounts, periodCode: string): PayrollJournalLine[] {
    const debits: [PayrollPostingRole, number][] = [
        ['WAGES_EXPENSE', run.totals.cashGrossMinor],
        ['EMPLOYER_CONTRIBUTIONS_EXPENSE', run.totals.employerContributionsMinor],
        // A credit is a negative debit until its side is known.
        ...runLiabilities(run).map((l): [PayrollPostingRole, number] => [l.liability, 0 - l.amountMinor]),
    ];
    return debits
        .filter(([, minor]) => minor !== 0)
        .map(([role, minor]) => ({
            role,
            debitMinor: minor > 0 ? minor : 0,
            creditMinor: minor < 0 ? 0 - minor : 0,
            memo: `Payroll ${periodCode}: ${MEMO[role]}`,
        }));
}
