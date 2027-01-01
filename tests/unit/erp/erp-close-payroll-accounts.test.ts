/**
 * The order the close lists payroll accounts in, whatever order the runs and
 * the ledger are read in: one liability kept on two accounts, and accounts no
 * run explains.
 */
import { payrollFigures, type PayrollRunOwed } from '@/lib/erp/close/payroll';
import type { PayrollPostingRole } from '@/lib/erp/payroll/posting';

const accounts = (netPay: string): Record<PayrollPostingRole, string> => ({
    WAGES_EXPENSE: '604', EMPLOYER_CONTRIBUTIONS_EXPENSE: '605', NET_PAY: netPay, INCOME_TAX: '454', STATE_INSURANCE: '455',
    SUPPLEMENTARY_PENSION: '456', PROFESSIONAL_PENSION: '457', HEALTH_INSURANCE: '458', NET_DEDUCTIONS: '499', VOUCHER_TAX: '459',
});
const run = (netPay: string, minor: number): PayrollRunOwed => ({ accounts: accounts(netPay), obligations: [{ liability: 'NET_PAY', employerMinor: 0, employeeMinor: minor }] });
const payrollAccounts = new Set(['421', '422', '423', '454']);

describe('payroll accounts beside the runs', () => {
    it('lists one liability kept on two accounts under each, in the order of the accounts', () => {
        const booked = new Map([['421', BigInt(-300)], ['422', BigInt(-700)]]);
        const shown = (runs: PayrollRunOwed[]) => payrollFigures('EUR', runs, booked, payrollAccounts).map((f) => [f.figure, f.accountCode, f.sourceMinor, f.differenceMinor]);
        const both = [['PAYROLL_NET_PAY', '421', '-300', '0'], ['PAYROLL_NET_PAY', '422', '-700', '0']];
        expect(shown([run('422', 700), run('421', 300)])).toEqual(both);
        expect(shown([run('421', 300), run('422', 700)])).toEqual(both);
    });

    it('names every account no run explains, in the order of the accounts, and none that holds nothing', () => {
        const unexplained = (codes: [string, number][]) =>
            payrollFigures('EUR', [], new Map(codes.map(([c, m]) => [c, BigInt(m)])), payrollAccounts).map((f) => [f.figure, f.accountCode, f.ledgerMinor]);
        const three = [['PAYROLL_OTHER', '421', '-5'], ['PAYROLL_OTHER', '423', '9'], ['PAYROLL_OTHER', '454', '-1']];
        expect(unexplained([['454', -1], ['422', 0], ['421', -5], ['423', 9]])).toEqual(three);
        expect(unexplained([['421', -5], ['423', 9], ['454', -1]])).toEqual(three);
    });
});
