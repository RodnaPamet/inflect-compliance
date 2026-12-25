/**
 * P18.3: a year's statements from the ledger's sums per account (pure). The
 * release gate's arithmetic: assets equal equity and liabilities, the cash
 * flow ends at the cash on the balance sheet, the income statement, the result
 * and the trial balance agree before and after the closing transfer, and a
 * balance no line takes is named and never dropped.
 */
import { buildStatements, totalsOf, type StatementAccountInput, type StatementOverride } from '@/lib/erp/statements/builder';
import {
    CASH_FLOW_LINES, defaultCashFlowLine, EQUITY_COLUMNS, isCashLine, linesOfStatement, placementOf, STATEMENT_LINES, statementLineOf,
} from '@/lib/erp/statements/catalogue';

type Sums = Partial<Record<'opening' | 'debit' | 'credit' | 'transfer' | 'cashIn' | 'cashOut', number>>;

function account(code: string, statementLine: string | null, s: Sums): StatementAccountInput {
    const minor = (v: number | undefined) => BigInt(v ?? 0);
    return {
        accountId: `acc-${code}`, code, label: `Account ${code}`, statementLine,
        openingMinor: minor(s.opening), debitMinor: minor(s.debit), creditMinor: minor(s.credit), transferMinor: minor(s.transfer),
        cashReceiptMinor: minor(s.cashIn), cashPaymentMinor: minor(s.cashOut),
    };
}

/**
 * Opened with cash 1000.00 and a machine 500.00 against capital 1000.00 and
 * earlier profit 500.00. In the year: a cash sale 800.00, rent paid 300.00,
 * depreciation 100.00 and a tax charge 40.00 still owed. Result 360.00.
 */
function year(transferred: boolean): StatementAccountInput[] {
    const t = (n: number) => (transferred ? n : 0);
    return [
        account('503', 'BS.B.IV.2', { opening: 100000, debit: 80000, credit: 30000 }),
        account('204', 'BS.A.II.2', { opening: 50000, credit: 10000 }),
        account('101', 'BS.C.I', { opening: -100000 }),
        account('122', 'BS.C.V', { opening: -50000 }),
        account('123', 'BS.C.VI', { credit: t(36000), transfer: -t(36000) }),
        account('452', 'BS.E.8.3', { credit: 4000 }),
        account('702', 'PL.1', { debit: t(80000), credit: 80000, transfer: t(80000), cashIn: 80000 }),
        account('602', 'PL.11', { debit: 30000, credit: t(30000), transfer: -t(30000), cashOut: 30000 }),
        account('603', 'PL.14', { debit: 10000, credit: t(10000), transfer: -t(10000) }),
        account('609', 'PL.17', { debit: 4000, credit: t(4000), transfer: -t(4000) }),
    ];
}

const failing = (accounts: StatementAccountInput[], overrides?: ReadonlyMap<string, StatementOverride>) =>
    buildStatements(accounts, overrides).checks.filter((c) => !c.passes).map((c) => c.check);

describe('the catalogue', () => {
    it('names every line once, under a total of its own statement', () => {
        const codes = STATEMENT_LINES.map((l) => l.code);
        expect(new Set(codes).size).toBe(codes.length);
        for (const l of STATEMENT_LINES) {
            if (l.parent === null) continue;
            const parent = statementLineOf(l.parent);
            expect(parent?.kind).toBe('TOTAL');
            expect(parent?.statement).toBe(l.statement);
        }
        for (const l of STATEMENT_LINES.filter((x) => x.kind === 'TOTAL')) {
            expect(STATEMENT_LINES.some((c) => c.parent === l.code)).toBe(true);
        }
        for (const l of STATEMENT_LINES) expect([l.label.bg.length > 0, l.label.en.length > 0]).toEqual([true, true]);
    });

    it('places an account on a leaf, off the balance, or says why it cannot', () => {
        expect(placementOf('BS.A.II.2')).toEqual({ at: 'LINE', line: statementLineOf('BS.A.II.2') });
        expect(placementOf('OB.9')).toEqual({ at: 'OFF_BALANCE' });
        expect(placementOf(null)).toEqual({ at: 'UNMAPPED', why: 'NO_LINE' });
        expect(placementOf('BS.B')).toEqual({ at: 'UNMAPPED', why: 'LINE_IS_A_TOTAL' });
        expect(placementOf('BS.NOPE')).toEqual({ at: 'UNMAPPED', why: 'UNKNOWN_LINE' });
        // Cash-flow lines come from movements, so no account sits on one.
        expect(placementOf('CF.A.1')).toEqual({ at: 'UNMAPPED', why: 'UNKNOWN_LINE' });
    });

    it('sends every leaf to a cash-flow line that exists, by the most specific rule', () => {
        for (const l of [...linesOfStatement('BALANCE_SHEET'), ...linesOfStatement('INCOME_STATEMENT')]) {
            expect(CASH_FLOW_LINES).toContain(defaultCashFlowLine(l.code));
        }
        expect(defaultCashFlowLine('BS.A.II.1')).toBe('CF.B.1');
        expect(defaultCashFlowLine('BS.A.III')).toBe('CF.B.2');
        expect(defaultCashFlowLine('BS.E.8.1')).toBe('CF.A.3');
        expect(defaultCashFlowLine('PL.1')).toBe('CF.A.1');
        expect(defaultCashFlowLine('PL.17')).toBe('CF.A.6');
        expect(defaultCashFlowLine(null)).toBe('CF.A.8');
        expect([isCashLine('BS.B.IV.1'), isCashLine('BS.B.III'), isCashLine(null)]).toEqual([true, false, false]);
    });
});

describe('buildStatements', () => {
    it.each([[false, 'before'], [true, 'after']] as const)('ties out %s (%s the closing transfer)', (transferred, _when) => {
        const built = buildStatements(year(transferred));
        expect(built.checks.filter((c) => !c.passes)).toEqual([]);
        const totals = totalsOf(built.leaves);
        const of = (code: string) => (totals.get(code) ?? BigInt(0)).toString();
        expect([of('BS.ASSETS'), of('BS.FUNDING')]).toEqual(['190000', '190000']);
        expect([of('PL.INCOME'), of('PL.EXPENSE'), of('PL.PRETAX'), of('PL.RESULT')]).toEqual(['80000', '40000', '40000', '36000']);
        expect([of('BS.C.V'), of('BS.C.VI'), of('BS.E.8.3')]).toEqual(['50000', '36000', '4000']);
        expect([of('CF.OPENING'), of('CF.A.1'), of('CF.NET'), of('CF.CLOSING'), of('BS.B.IV')]).toEqual(['100000', '50000', '50000', '150000', '150000']);
        const row = (r: 'OPENING' | 'RESULT' | 'INCREASES' | 'DECREASES' | 'CLOSING') => EQUITY_COLUMNS.map((c) => Number(built.equity.get(r)?.get(c)));
        expect(row('OPENING')).toEqual([100000, 0, 0, 0, 50000, 0]);
        expect(row('RESULT')).toEqual([0, 0, 0, 0, 0, 36000]);
        expect(row('INCREASES')).toEqual([0, 0, 0, 0, 0, 0]);
        expect(row('DECREASES')).toEqual([0, 0, 0, 0, 0, 0]);
        expect(row('CLOSING')).toEqual([100000, 0, 0, 0, 50000, 36000]);
    });

    it('keeps the accounts behind every line, and they add up to it', () => {
        const built = buildStatements(year(true));
        for (const [line, minor] of built.leaves) {
            if (line === 'CF.OPENING') continue;
            const sum = (built.shares.get(line) ?? []).reduce((s, x) => s + x.minor, BigInt(0));
            expect([line, sum.toString()]).toEqual([line, minor.toString()]);
        }
        expect(built.cashSides.get('CF.A.1')).toEqual({ inMinor: BigInt(80000), outMinor: BigInt(30000) });
    });

    it('names a balance no line takes, and refuses to call the statements complete', () => {
        const accounts = [...year(true), account('498', null, { debit: 1200 }), account('499', 'BS.E', { credit: 1200 })];
        const built = buildStatements(accounts);
        expect(built.unmapped.map((u) => [u.code, u.why, u.closingMinor.toString()])).toEqual([['498', 'NO_LINE', '1200'], ['499', 'LINE_IS_A_TOTAL', '-1200']]);
        expect(built.checks.find((c) => c.check === 'UNMAPPED')).toEqual({ check: 'UNMAPPED', passes: false, about: ['498', '499'] });
        // Even an account that came back to zero is named: its movement went nowhere.
        expect(failing([...year(true), account('497', null, { debit: 5, credit: 5 })])).toEqual(['UNMAPPED']);
    });

    it('catches a lost amount, a transfer to the wrong equity line and an untransferred earlier year', () => {
        const lost = year(true).map((a) => (a.code === '503' ? { ...a, debitMinor: a.debitMinor - BigInt(1) } : a));
        expect(failing(lost)).toEqual(['TRIAL_BALANCE', 'BALANCE_SHEET', 'CASH']);
        const wrong = year(true).map((a) => (a.code === '123' ? { ...a, statementLine: 'BS.C.IV' } : a));
        expect(failing(wrong)).toContain('RESULT');
        const open = [...year(true), account('601', 'PL.10', { opening: 700 }), account('401', 'BS.E.4', { opening: -700 })];
        const built = buildStatements(open);
        expect(built.checks.filter((c) => !c.passes)).toEqual([{ check: 'OPENING_RESULT', passes: false, about: ['601'] }]);
        // It is an earlier year's cost, never this year's.
        expect(built.leaves.get('BS.C.V')?.toString()).toBe('49300');
        expect(totalsOf(built.leaves).get('PL.RESULT')?.toString()).toBe('36000');
    });

    it('checks that off-balance accounts balance among themselves', () => {
        expect(failing([...year(true), account('911', 'OB.1', { debit: 900 }), account('989', 'OB.2', { credit: 900 })])).toEqual([]);
        expect(failing([...year(true), account('911', 'OB.1', { debit: 900 })])).toEqual(['TRIAL_BALANCE', 'OFF_BALANCE']);
    });

    it('moves an account to another cash-flow line or equity column when a person mapped it', () => {
        const overrides = new Map<string, StatementOverride>([
            ['702', { cashFlowLine: 'CF.A.8', equityColumn: null }], ['122', { cashFlowLine: null, equityColumn: 'BS.C.IV' }],
        ]);
        const built = buildStatements(year(true), overrides);
        expect(built.checks.filter((c) => !c.passes)).toEqual([]);
        expect([built.leaves.get('CF.A.8')?.toString(), built.leaves.get('CF.A.1')?.toString()]).toEqual(['80000', '-30000']);
        expect(built.equity.get('OPENING')?.get('BS.C.IV')?.toString()).toBe('50000');
    });

    it('shows capital paid in and a dividend as the year\'s own movements of equity', () => {
        const built = buildStatements([
            account('503', 'BS.B.IV.2', { debit: 50000, credit: 12000 }),
            account('101', 'BS.C.I', { credit: 50000, cashIn: 50000 }),
            account('122', 'BS.C.V', { debit: 12000, cashOut: 12000 }),
        ]);
        expect(built.checks.filter((c) => !c.passes)).toEqual([]);
        expect([built.leaves.get('CF.C.2')?.toString(), built.leaves.get('CF.A.7')?.toString()]).toEqual(['50000', '-12000']);
        expect(built.equity.get('INCREASES')?.get('BS.C.I')?.toString()).toBe('50000');
        expect(built.equity.get('DECREASES')?.get('BS.C.V')?.toString()).toBe('-12000');
    });
});
