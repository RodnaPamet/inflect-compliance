/**
 * P18.3 review: cases the statements' first suites did not ask (pure). A
 * result transferred, taken back and transferred again is no movement of
 * equity; remeasured cash is an exchange difference and never a receipt; every
 * kind of account's money lands on its own cash-flow line; and a prior year
 * filed in thousands of levs keeps its own rounding.
 */
import { buildStatements, type StatementAccountInput } from '@/lib/erp/statements/builder';
import { STATEMENT_LINES } from '@/lib/erp/statements/catalogue';
import { convertPrior, readFiledFigures, traceOpening } from '@/lib/erp/statements/comparatives';
import { statementContent } from '@/lib/erp/statements/content';

const ZERO = BigInt(0);
const account = (code: string, statementLine: string | null, over: Partial<StatementAccountInput>): StatementAccountInput => ({
    accountId: `acc-${code}`, code, label: `Account ${code}`, statementLine,
    openingMinor: ZERO, debitMinor: ZERO, creditMinor: ZERO, transferMinor: ZERO, cashReceiptMinor: ZERO, cashPaymentMinor: ZERO, ...over,
});
const m = (n: number) => BigInt(n);
const failing = (b: ReturnType<typeof buildStatements>) => b.checks.filter((c) => !c.passes).map((c) => c.check);
const cell = (b: ReturnType<typeof buildStatements>, row: 'INCREASES' | 'DECREASES', col: 'BS.C.V' | 'BS.C.VI') => b.equity.get(row)?.get(col)?.toString();

describe('the year\'s result, transferred twice', () => {
    /** A cash sale of 100.00; the transfer posted, taken back and posted again. */
    const accounts = [
        account('503', 'BS.B.IV.2', { debitMinor: m(10000) }),
        account('702', 'PL.1', { debitMinor: m(20000), creditMinor: m(20000), transferMinor: m(10000), transferUndoneMinor: m(10000), cashReceiptMinor: m(10000) }),
        account('123', 'BS.C.VI', { debitMinor: m(10000), creditMinor: m(20000), transferMinor: m(-10000), transferUndoneMinor: m(10000) }),
    ];

    it('is no increase and no decrease of equity', () => {
        const built = buildStatements(accounts);
        expect(failing(built)).toEqual([]);
        expect([cell(built, 'INCREASES', 'BS.C.V'), cell(built, 'DECREASES', 'BS.C.V')]).toEqual(['0', '0']);
        expect(built.leaves.get('BS.C.VI')?.toString()).toBe('10000');
    });
});

describe('cash remeasured at the closing rate', () => {
    /** 100.00 of a dollar account's rise, and 30.00 of interest received. */
    const accounts = [
        account('503', 'BS.B.IV.2', { debitMinor: m(3000) }), account('508', 'BS.B.IV.2', { debitMinor: m(10000) }),
        account('724', 'PL.5', { creditMinor: m(13000), cashReceiptMinor: m(3000), exchangeReceiptMinor: m(10000) }),
    ];

    it('is an exchange difference and not money received', () => {
        const built = buildStatements(accounts);
        expect(failing(built)).toEqual([]);
        expect([built.leaves.get('CF.A.5')?.toString(), built.leaves.get('CF.A.4')?.toString()]).toEqual(['10000', '3000']);
        expect(built.cashSides.get('CF.A.5')).toEqual({ inMinor: m(10000), outMinor: ZERO });
        expect(built.shares.get('CF.A.5')?.map((s) => s.code)).toEqual(['724']);
    });

    it('goes where a person mapped the account, when somebody did', () => {
        const built = buildStatements(accounts, new Map([['724', { cashFlowLine: 'CF.A.8', equityColumn: null }]]));
        expect(built.leaves.get('CF.A.8')?.toString()).toBe('13000');
        expect(built.leaves.get('CF.A.5')).toBeUndefined();
    });
});

describe('the cash flow of every kind of account', () => {
    const KINDS: readonly (readonly [string, string])[] = [
        ['BS.A.I.1', 'CF.B.1'], ['BS.A.II.2', 'CF.B.1'], ['BS.A.III', 'CF.B.2'], ['BS.B.I.1', 'CF.A.1'], ['BS.B.II.1', 'CF.A.1'], ['BS.B.II.2', 'CF.C.3'],
        ['BS.B.III', 'CF.A.2'], ['BS.C.I', 'CF.C.2'], ['BS.C.V', 'CF.A.7'], ['BS.E.1', 'CF.C.1'], ['BS.E.2', 'CF.C.3'], ['BS.E.4', 'CF.A.1'], ['BS.E.8.1', 'CF.A.3'],
        ['BS.E.8.2', 'CF.A.3'], ['BS.E.8.3', 'CF.A.8'], ['PL.1', 'CF.A.1'], ['PL.5', 'CF.A.4'], ['PL.11', 'CF.A.1'], ['PL.12', 'CF.A.3'], ['PL.16', 'CF.A.4'], ['PL.17', 'CF.A.6'],
    ];

    it.each(KINDS)('puts money against %s on %s', (statementLine, cashLine) => {
        expect(STATEMENT_LINES.find((l) => l.code === statementLine)?.kind).toBe('LEAF');
        const built = buildStatements([account('503', 'BS.B.IV.2', { creditMinor: m(700) }), account('900', statementLine, { debitMinor: m(700), cashPaymentMinor: m(700) })]);
        expect(built.leaves.get(cashLine)?.toString()).toBe('-700');
        expect([...built.leaves].filter(([c]) => c.startsWith('CF.') && c !== 'CF.OPENING').map(([c]) => c)).toEqual([cashLine]);
        expect(built.checks.find((c) => c.check === 'CASH')?.passes).toBe(true);
    });

    it('keeps money against an account no line takes in the cash flow, and still refuses the year', () => {
        const built = buildStatements([account('503', 'BS.B.IV.2', { creditMinor: m(700) }), account('499', null, { debitMinor: m(700), cashPaymentMinor: m(700) })]);
        expect(built.leaves.get('CF.A.8')?.toString()).toBe('-700');
        expect(failing(built)).toEqual(['BALANCE_SHEET', 'UNMAPPED']);
    });
});

describe('a prior year filed in thousands of levs', () => {
    const filed = readFiledFigures('THOUSANDS', [
        { line: 'BS.A.II.2', amount: '7000.00' }, { line: 'BS.B.IV.2', amount: '4000.00' }, { line: 'BS.C.I', amount: '5000.00' }, { line: 'BS.C.VI', amount: '3000.00' },
        { line: 'BS.E.4', amount: '3000.00' }, { line: 'PL.1', amount: '9000.00' }, { line: 'PL.11', amount: '6000.00' },
    ]);
    const prior = () => {
        if (!('figures' in filed)) throw new Error(filed.problem);
        return {
            source: 'FILED_FIGURES' as const, sourceId: 'c1', sourceHash: 'h', fiscalYear: 2025, currency: 'BGN' as const, statedIn: 'THOUSANDS' as const,
            leaves: new Map(filed.figures.lines.map((l) => [l.line, BigInt(l.minor)])),
        };
    };

    it('converts line by line at the full rate, and a total is the sum of its lines', () => {
        const { leaves, bridge } = convertPrior(prior(), 'EUR');
        // 7,000 lev is 3,579.04 euro, 4,000 is 2,045.17, and 11,000 by itself is 5,624.21.
        expect([leaves.get('BS.A.II.2'), leaves.get('BS.B.IV.2')].map(String)).toEqual(['357904', '204517']);
        expect(bridge.find((b) => b.line === 'BS.ASSETS')).toEqual({
            line: 'BS.ASSETS', kind: 'TOTAL', filedMinor: '1100000', convertedMinor: '562421', shownMinor: '562421', adjustmentMinor: '0',
        });
    });

    it('presents the prior column so that its thousands add up, and states every tie', () => {
        const built = buildStatements([account('503', 'BS.B.IV.2', { debitMinor: m(100) }), account('702', 'PL.1', { creditMinor: m(100), cashReceiptMinor: m(100) })]);
        const content = statementContent(built, prior(), 'EUR', 2, []);
        const thousands = (code: string) => Number(content.comparatives.lines.find((l) => l.line === code)?.thousands);
        // 3,579.04 and 2,045.17 euro are 4 and 2 thousand by themselves, and 5,624.21 is 6.
        expect(['BS.A.II.2', 'BS.B.IV.2', 'BS.ASSETS'].map(thousands)).toEqual([4, 2, 6]);
        // 2,556.46, 1,533.88 and 1,533.87 are 3, 2 and 2 by themselves and 6 together: the smallest remainder gives way.
        expect(['BS.C.I', 'BS.C.VI', 'BS.E.4', 'BS.FUNDING'].map(thousands)).toEqual([3, 2, 1, 6]);
        expect(content.comparatives.roundings).toContainEqual({ line: 'BS.E.4', roundedAlone: '2', presented: '1' });
        expect(content.comparatives).toMatchObject({ filedCurrency: 'BGN', statedIn: 'THOUSANDS', cashFlowGiven: false });
    });

    it('lets an opening differ by a thousand for the filing\'s own rounding, and by no more', () => {
        // 11,000 lev of assets were 5,624.21 euro; the ledger brings in its exact cents.
        const opening = (assets: number) => new Map([['BS.B.IV.2', m(assets)], ['BS.C.V', m(assets)]]);
        const check = (assets: number) => traceOpening(opening(assets), prior(), 'EUR', 4).check;
        expect(check(562421 + 99000).about).not.toContain('BS.ASSETS');
        expect(check(562421 + 110000).about).toContain('BS.ASSETS');
    });
});
