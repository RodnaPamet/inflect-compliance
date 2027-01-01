/**
 * What the pay runs of a month say beside the ledger (Inflect Business P23):
 * one figure per liability from totals alone, an account shared by several
 * compared whole, nothing dropped, and a withheld figure that still says
 * whether it matches and nothing more.
 */
import { figureMatches } from '@/lib/erp/close/contract';
import { payrollFigures, type PayrollRunOwed } from '@/lib/erp/close/payroll';
import { closeReading, withholdFigure } from '@/lib/erp/close/readings';
import { PAYROLL_LIABILITIES, type PayrollLiability } from '@/lib/erp/payroll/types';
import type { PayrollPostingRole } from '@/lib/erp/payroll/posting';

const ACCOUNTS: Record<PayrollPostingRole, string> = {
    WAGES_EXPENSE: '604', EMPLOYER_CONTRIBUTIONS_EXPENSE: '605', NET_PAY: '421', INCOME_TAX: '454', STATE_INSURANCE: '455',
    SUPPLEMENTARY_PENSION: '456', PROFESSIONAL_PENSION: '457', HEALTH_INSURANCE: '458', NET_DEDUCTIONS: '499', VOUCHER_TAX: '459',
};
const PAYROLL = new Set(['421', '454', '455', '456', '457', '458', '499']);
/** Employer's and employee's part of each liability; one that is not named is zero, as approval writes it. */
const run = (parts: Partial<Record<PayrollLiability, [number, number]>>, accounts: PayrollRunOwed['accounts'] = ACCOUNTS): PayrollRunOwed => ({
    accounts, obligations: PAYROLL_LIABILITIES.map((liability) => ({ liability, employerMinor: parts[liability]?.[0] ?? 0, employeeMinor: parts[liability]?.[1] ?? 0 })),
});
const booked = (moved: Record<string, number>) => new Map(Object.entries(moved).map(([code, minor]) => [code, BigInt(minor)]));
const JULY = run({ NET_PAY: [0, 700], INCOME_TAX: [0, 100], STATE_INSURANCE: [50, 40] });
const JULY_BOOKED = { '604': 840, '605': 50, '421': -700, '454': -100, '455': -90 };
const differing = (figures: ReturnType<typeof payrollFigures>) => figures.filter((f) => !figureMatches(f)).map((f) => [f.figure, f.accountCode, f.ledgerMinor, f.sourceMinor]);

describe('payrollFigures', () => {
    it('sets every liability beside its own account, the zero ones too', () => {
        const figures = payrollFigures('EUR', [JULY], booked(JULY_BOOKED), PAYROLL);
        expect(figures.map((f) => f.figure)).toEqual(PAYROLL_LIABILITIES.map((l) => `PAYROLL_${l}`));
        expect(figures.find((f) => f.figure === 'PAYROLL_STATE_INSURANCE')).toEqual({
            figure: 'PAYROLL_STATE_INSURANCE', accountCode: '455', currency: 'EUR', ledgerMinor: '-90', sourceMinor: '-90', differenceMinor: '0',
        });
        expect(differing(figures)).toEqual([]);
    });

    it('adds a correction to the run it corrects', () => {
        const back = run({ NET_PAY: [0, -30], INCOME_TAX: [0, -5] });
        expect(differing(payrollFigures('EUR', [JULY, back], booked({ ...JULY_BOOKED, '421': -670, '454': -95 }), PAYROLL))).toEqual([]);
        expect(differing(payrollFigures('EUR', [JULY, back], booked(JULY_BOOKED), PAYROLL))).toEqual([['PAYROLL_NET_PAY', '421', '-700', '-670'], ['PAYROLL_INCOME_TAX', '454', '-100', '-95']]);
    });

    it('differs where the ledger holds nothing, or holds less', () => {
        expect(differing(payrollFigures('EUR', [JULY], new Map(), PAYROLL)).map(([f]) => f)).toEqual(['PAYROLL_NET_PAY', 'PAYROLL_INCOME_TAX', 'PAYROLL_STATE_INSURANCE']);
        expect(differing(payrollFigures('EUR', [JULY], booked({ ...JULY_BOOKED, '454': -99 }), PAYROLL))).toEqual([['PAYROLL_INCOME_TAX', '454', '-99', '-100']]);
    });

    it('compares liabilities kept on one account together, and an expense kept there with them', () => {
        const shared = { ...ACCOUNTS, INCOME_TAX: '455', EMPLOYER_CONTRIBUTIONS_EXPENSE: '455' };
        const figures = payrollFigures('EUR', [run({ NET_PAY: [0, 700], INCOME_TAX: [0, 100], STATE_INSURANCE: [50, 40] }, shared)], booked({ '604': 840, '421': -700, '455': -140 }), PAYROLL);
        expect(figures.filter((f) => f.accountCode === '455').map((f) => [f.figure, f.sourceMinor])).toEqual([['PAYROLL_SEVERAL', '-140']]);
        expect(differing(figures)).toEqual([]);
    });

    it('reads each run on the accounts it was approved with', () => {
        const moved = run({ NET_PAY: [0, 300] }, { ...ACCOUNTS, NET_PAY: '499' });
        const figures = payrollFigures('EUR', [run({ NET_PAY: [0, 700] }), moved], booked({ '421': -700, '499': -300 }), PAYROLL);
        expect(differing(figures)).toEqual([]);
        expect(figures.find((f) => f.accountCode === '499')).toMatchObject({ figure: 'PAYROLL_SEVERAL', sourceMinor: '-300' });
    });

    it('names a run without accounts and a payroll account no run explains', () => {
        expect(differing(payrollFigures('EUR', [run({ NET_PAY: [0, 700] }, null)], new Map(), PAYROLL))).toEqual([['PAYROLL_NET_PAY', undefined, '0', '-700']]);
        // An ordinary account the journal also touched is not payroll's to explain.
        expect(differing(payrollFigures('EUR', [], booked({ '421': -5, '601': 5 }), PAYROLL))).toEqual([['PAYROLL_OTHER', '421', '-5', '0']]);
        expect(payrollFigures('EUR', [], new Map(), PAYROLL)).toEqual([]);
    });
});

describe('a withheld figure', () => {
    const [net] = payrollFigures('EUR', [JULY], booked(JULY_BOOKED), PAYROLL);
    const [short] = payrollFigures('EUR', [JULY], booked({ ...JULY_BOOKED, '421': -699 }), PAYROLL);

    it('keeps the liability and the answer, and no amount', () => {
        expect(withholdFigure(net)).toEqual({
            figure: 'PAYROLL_NET_PAY', accountCode: '421', currency: 'EUR', ledgerMinor: null, sourceMinor: null, differenceMinor: null, withheld: 'TOO_FEW_PEOPLE', matches: true,
        });
        expect(JSON.stringify(withholdFigure(short))).not.toMatch(/699|700/);
        expect([figureMatches(withholdFigure(net)), figureMatches(withholdFigure(short))]).toEqual([true, false]);
    });

    it('holds the month when it differs, and a month nothing was read for never agrees', () => {
        expect(closeReading('PAYROLL', true, [withholdFigure(net)], [], 'x').agrees).toBe(true);
        expect(closeReading('PAYROLL', true, [withholdFigure(net), withholdFigure(short)], [], 'x').agrees).toBe(false);
        expect(closeReading('PAYROLL', false, [], [], 'x').agrees).toBe(false);
    });

    it('never matches when its amounts are gone and nobody says so', () => {
        expect(figureMatches({ differenceMinor: null })).toBe(false);
    });
});
