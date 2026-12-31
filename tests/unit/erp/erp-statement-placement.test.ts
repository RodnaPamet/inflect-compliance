/**
 * Where an account lands in the statements when it is out of the ordinary: a
 * balance no line takes, a transfer that was taken back, an equity column a
 * person chose, two accounts on one line, and what a revision lost or gained.
 */
import { buildStatements, isStatementLeaf, type StatementAccountInput } from '@/lib/erp/statements/builder';
import { statementContent, statementDifferences } from '@/lib/erp/statements/content';

const ZERO = BigInt(0);
type Sums = { opening?: number; debit?: number; credit?: number; transfer?: number; undone?: number };
const account = (code: string, statementLine: string | null, s: Sums = {}): StatementAccountInput => ({
    accountId: `acc-${code}`, code, label: `Account ${code}`, statementLine,
    openingMinor: BigInt(s.opening ?? 0), debitMinor: BigInt(s.debit ?? 0), creditMinor: BigInt(s.credit ?? 0), transferMinor: BigInt(s.transfer ?? 0),
    cashReceiptMinor: ZERO, cashPaymentMinor: ZERO, ...(s.undone === undefined ? {} : { transferUndoneMinor: BigInt(s.undone) }),
});
const cell = (built: ReturnType<typeof buildStatements>, row: 'OPENING' | 'INCREASES' | 'DECREASES' | 'CLOSING', col: 'BS.C.IV' | 'BS.C.V' | 'BS.C.VI') =>
    Number(built.equity.get(row)?.get(col));

describe('an account no line takes', () => {
    it('is named once anything moved in it, also when it ends at zero, and not when nothing did', () => {
        const built = buildStatements([
            account('901', null), account('902', null, { opening: 500, credit: 500 }), account('903', null, { debit: 700, credit: 700 }), account('904', null, { debit: 1, credit: 0 }),
        ]);
        expect(built.unmapped.map((u) => [u.code, Number(u.openingMinor), Number(u.closingMinor)])).toEqual([['902', 500, 0], ['903', 0, 0], ['904', 0, 1]]);
        expect(built.checks.find((c) => c.check === 'UNMAPPED')).toEqual({ check: 'UNMAPPED', passes: false, about: ['902', '903', '904'] });
    });
});

describe('the changes in equity', () => {
    it('leave out a transfer that was taken back, so neither column counts it', () => {
        // The transfer of 360.00 was reversed: 360.00 is in the debits and in the credits, and moved nothing.
        const sums = { opening: -50000, debit: 36000, credit: 36000 };
        const undone = buildStatements([account('123', 'BS.C.VI', { ...sums, undone: 36000 })]);
        expect([cell(undone, 'INCREASES', 'BS.C.V'), cell(undone, 'DECREASES', 'BS.C.V'), cell(undone, 'CLOSING', 'BS.C.V')]).toEqual([0, 0, 50000]);
        const moved = buildStatements([account('123', 'BS.C.VI', sums)]);
        expect([cell(moved, 'INCREASES', 'BS.C.V'), cell(moved, 'DECREASES', 'BS.C.V'), cell(moved, 'CLOSING', 'BS.C.V')]).toEqual([36000, -36000, 50000]);
    });

    it("show a year's loss as the result, and not again as a decrease when it is transferred", () => {
        // Expense of 300.00 still owed and nothing earned, transferred to the result account.
        const built = buildStatements([
            account('602', 'PL.11', { debit: 30000, credit: 30000, transfer: -30000 }), account('123', 'BS.C.VI', { debit: 30000, transfer: 30000 }), account('499', 'BS.E.8.3', { credit: 30000 }),
        ]);
        expect([cell(built, 'DECREASES', 'BS.C.V'), cell(built, 'CLOSING', 'BS.C.V'), cell(built, 'CLOSING', 'BS.C.VI')]).toEqual([0, 0, -30000]);
        expect(built.checks.filter((c) => !c.passes)).toEqual([]);
    });

    it("go to the column a person chose, and never to the year's own result", () => {
        const reserve = account('117', 'BS.C.IV', { opening: -20000, credit: 1000 });
        const at = (equityColumn: string | null) => buildStatements([reserve], new Map([['117', { cashFlowLine: null, equityColumn }]]));
        expect(cell(at(null), 'CLOSING', 'BS.C.IV')).toBe(21000);
        expect([cell(at('BS.C.V'), 'CLOSING', 'BS.C.V'), cell(at('BS.C.V'), 'CLOSING', 'BS.C.IV')]).toEqual([21000, 0]);
        // Only the income statement fills the year's result, so an earlier year's column takes it.
        expect([cell(at('BS.C.VI'), 'CLOSING', 'BS.C.V'), cell(at('BS.C.VI'), 'CLOSING', 'BS.C.VI')]).toEqual([21000, 0]);
    });
});

describe('the accounts behind a line', () => {
    it('are in the order of their codes, whatever order the ledger is read in', () => {
        const accounts = ['5032', '5031', '5033'].map((code) => account(code, 'BS.B.IV.2', { opening: 100 }));
        expect(buildStatements(accounts).shares.get('BS.B.IV.2')?.map((s) => s.code)).toEqual(['5031', '5032', '5033']);
    });
});

describe('a line a figure may be stated for', () => {
    it('is a leaf, never a total and never an unknown code', () => {
        expect(['BS.B.IV.2', 'PL.1', 'BS.C', 'BS.ASSETS', 'BS.NOWHERE', ''].map(isStatementLeaf)).toEqual([true, true, false, false, false, false]);
    });
});

describe('two revisions of one set', () => {
    const content = (cash: number) => statementContent(buildStatements([account('503', 'BS.B.IV.2', { opening: cash })]), null, 'EUR', 1, []).statements;

    it('differ from zero for a line only one of them has, and to zero for one that is gone', () => {
        const whole = content(1000);
        const without = { ...whole, balanceSheet: whole.balanceSheet.filter((l) => l.line !== 'BS.B.IV.2') };
        expect(statementDifferences(whole, without)).toEqual([{ line: 'BS.B.IV.2', priorMinor: '0', minor: '1000', changeMinor: '1000' }]);
        expect(statementDifferences(without, whole)).toEqual([{ line: 'BS.B.IV.2', priorMinor: '1000', minor: '0', changeMinor: '-1000' }]);
        expect(statementDifferences(whole, whole)).toEqual([]);
        expect(statementDifferences(whole, null)).toEqual([]);
    });
});
