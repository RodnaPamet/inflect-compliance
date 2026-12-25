/**
 * P18.3: comparatives, the euro bridge, thousands, the stored content and its
 * differences, and the CSV (pure). Prior figures keep their way from the lev
 * line by line, and every rounding is stated.
 */
import { buildStatements, totalsOf, type StatementAccountInput } from '@/lib/erp/statements/builder';
import { convertPrior, parseStatementAmount, readFiledFigures, traceOpening, type PriorFigures } from '@/lib/erp/statements/comparatives';
import { inThousands, statementContent, statementDifferences, storedLeaves } from '@/lib/erp/statements/content';
import { statementsCsv } from '@/lib/erp/statements/export';
import { presentInUnits, roundToUnit } from '@/lib/erp/statements/rounding';

const big = (v: number) => BigInt(v);
const leaves = (o: Record<string, number>) => new Map(Object.entries(o).map(([k, v]) => [k, big(v)]));
const prior = (over: Partial<PriorFigures> & { leaves: ReadonlyMap<string, bigint> }): PriorFigures => ({
    source: 'FILED_FIGURES', sourceId: 'p1', sourceHash: 'h1', fiscalYear: 2025, currency: 'BGN', statedIn: 'EXACT', ...over,
});

describe('rounding', () => {
    it('rounds half away from zero and presents lines that add up to the rounded total', () => {
        expect([roundToUnit(big(150000), big(100000)), roundToUnit(big(-150000), big(100000)), roundToUnit(big(149999), big(100000))]).toEqual([big(2), big(-2), big(1)]);
        const units = presentInUnits([big(140000), big(140000), big(140000)], big(100000));
        expect(units).toEqual([big(2), big(1), big(1)]);
        expect(presentInUnits([big(-60000), big(160000)], big(100000)).reduce((s, v) => s + v, big(0))).toBe(big(1));
    });

    it('states every line whose thousands are not its own rounding', () => {
        const { thousands, roundings } = inThousands(leaves({ 'PL.1': 140000, 'PL.4': 140000, 'PL.5': 140000 }));
        expect(['PL.1', 'PL.4', 'PL.5', 'PL.INCOME'].map((c) => thousands.get(c))).toEqual([big(2), big(1), big(1), big(4)]);
        expect(roundings).toContainEqual({ line: 'PL.1', roundedAlone: '1', presented: '2' });
    });
});

describe('comparatives', () => {
    it('converts lev line by line and keeps the way of every figure: 20.00 lev is 10.23 euro', () => {
        const { leaves: eur, bridge } = convertPrior(prior({ leaves: leaves({ 'BS.B.IV.2': 2000, 'BS.C.I': 2000 }) }), 'EUR');
        expect(eur.get('BS.B.IV.2')).toBe(big(1023));
        expect(bridge.find((b) => b.line === 'BS.B.IV.2')).toEqual({
            line: 'BS.B.IV.2', kind: 'LEAF', filedMinor: '2000', convertedMinor: '1023', shownMinor: '1023', adjustmentMinor: '0',
        });
    });

    it('shows how far a total of converted lines is from the total converted by itself', () => {
        const { bridge } = convertPrior(prior({ leaves: leaves({ 'BS.B.II.1': 1, 'BS.B.II.4': 1, 'BS.B.IV.1': 1, 'BS.C.I': 3 }) }), 'EUR');
        const assets = bridge.find((b) => b.line === 'BS.ASSETS');
        // Three lines of 0.01 lev are 0.01 euro each; 0.03 lev is 0.02 euro.
        expect(assets).toEqual({ line: 'BS.ASSETS', kind: 'TOTAL', filedMinor: '3', convertedMinor: '2', shownMinor: '3', adjustmentMinor: '1' });
        expect(bridge.filter((b) => b.kind === 'LEAF').every((b) => b.adjustmentMinor === '0')).toBe(true);
    });

    it('converts nothing in the same currency, and never euro into lev', () => {
        const same = prior({ currency: 'EUR', leaves: leaves({ 'BS.C.I': 5 }) });
        expect(convertPrior(same, 'EUR')).toEqual({ leaves: same.leaves, bridge: [] });
        expect(() => convertPrior(same, 'BGN')).toThrow('Only lev figures are converted');
    });

    it('reads typed figures only when they agree with themselves', () => {
        const good = [{ line: 'BS.B.IV.2', amount: '1500.00' }, { line: 'BS.C.I', amount: '1000' }, { line: 'BS.C.VI', amount: '500' }, { line: 'PL.1', amount: '500.00' }];
        expect(readFiledFigures('EXACT', good)).toEqual({
            figures: { statedIn: 'EXACT', lines: [{ line: 'BS.B.IV.2', minor: '150000' }, { line: 'BS.C.I', minor: '100000' }, { line: 'BS.C.VI', minor: '50000' }, { line: 'PL.1', minor: '50000' }] },
        });
        const problem = (statedIn: 'EXACT' | 'THOUSANDS', lines: { line: string; amount: string }[]) => {
            const r = readFiledFigures(statedIn, lines);
            return 'problem' in r ? r.problem : null;
        };
        expect(problem('EXACT', [{ line: 'BS.B', amount: '1' }])).toBe('LINE_UNKNOWN');
        expect(problem('EXACT', [...good, good[0]])).toBe('LINE_REPEATED');
        expect(problem('EXACT', [{ line: 'BS.C.I', amount: '1,00' }])).toBe('AMOUNT_INVALID');
        expect(problem('THOUSANDS', good)).toBe('NOT_WHOLE_THOUSANDS');
        expect(problem('EXACT', good.slice(1))).toBe('NOT_BALANCED');
        expect(problem('EXACT', good.slice(0, 3))).toBe('RESULT_DIFFERS');
        expect(problem('EXACT', [...good, { line: 'CF.OPENING', amount: '9' }])).toBe('CASH_DIFFERS');
        expect([parseStatementAmount('-12.5'), parseStatementAmount('1e3'), parseStatementAmount(5)]).toEqual([big(-1250), null, null]);
    });

    it('traces the opening to the prior year: the result becomes an earlier year\'s', () => {
        const before = prior({ currency: 'EUR', leaves: leaves({ 'BS.B.IV.2': 1500, 'BS.C.I': 1000, 'BS.C.V': 200, 'BS.C.VI': 300 }) });
        const opened = leaves({ 'BS.B.IV.2': 1500, 'BS.C.I': 1000, 'BS.C.V': 500 });
        expect(traceOpening(opened, before, 'EUR', 3)).toEqual({ check: { check: 'OPENING_TRACE', passes: true, about: [] }, differences: [] });
        // One cent off is refused where nothing was converted.
        const off = traceOpening(leaves({ 'BS.B.IV.2': 1501, 'BS.C.I': 1001, 'BS.C.V': 500 }), before, 'EUR', 3);
        expect(off.check).toEqual({ check: 'OPENING_TRACE', passes: false, about: ['BS.ASSETS', 'BS.C'] });
        expect(off.differences).toEqual([{ line: 'BS.B.IV.2', priorMinor: '1500', openingMinor: '1501' }, { line: 'BS.C.I', priorMinor: '1000', openingMinor: '1001' }]);
        // A line that moved inside a total is named, not refused.
        const moved = traceOpening(leaves({ 'BS.B.IV.1': 1500, 'BS.C.I': 1000, 'BS.C.V': 500 }), before, 'EUR', 3);
        expect([moved.check.passes, moved.differences.length]).toEqual([true, 2]);
    });

    it('needs a prior year for anything brought in, and allows a cent per line converted', () => {
        expect(traceOpening(leaves({ 'BS.B.IV.2': 5, 'BS.C.I': 5 }), null, 'EUR', 2).check).toEqual({ check: 'OPENING_TRACE', passes: false, about: ['NO_PRIOR_YEAR'] });
        expect(traceOpening(new Map(), null, 'EUR', 0).check.passes).toBe(true);
        const lev = prior({ leaves: leaves({ 'BS.B.IV.2': 2000, 'BS.C.I': 2000 }) });
        expect(traceOpening(leaves({ 'BS.B.IV.2': 1024, 'BS.C.I': 1024 }), lev, 'EUR', 2).check.passes).toBe(true);
        expect(traceOpening(leaves({ 'BS.B.IV.2': 1523, 'BS.C.I': 1523 }), lev, 'EUR', 2).check.passes).toBe(false);
    });
});

describe('the stored content', () => {
    const accounts = (sale: number): StatementAccountInput[] => {
        const a = (code: string, statementLine: string, debit: number, credit: number, cashIn = 0): StatementAccountInput => ({
            accountId: `acc-${code}`, code, label: `=Account ${code}`, statementLine, openingMinor: big(0), debitMinor: big(debit), creditMinor: big(credit), transferMinor: big(0),
            cashReceiptMinor: big(cashIn), cashPaymentMinor: big(0),
        });
        return [a('503', 'BS.B.IV.2', 100000 + sale, 0), a('101', 'BS.C.I', 0, 100000, 100000), a('702', 'PL.1', 0, sale, sale)];
    };
    const content = (sale: number, p: PriorFigures | null = null) => statementContent(buildStatements(accounts(sale)), p, 'EUR', 3, [{ check: 'MONTHS', passes: true }]);

    it('counts what blocks it, and keeps amounts as text', () => {
        const c = content(25050);
        expect(c.blockerCount).toBe(0);
        expect(c.comparatives.source).toBe('NONE');
        const cash = c.statements.balanceSheet.find((l) => l.line === 'BS.B.IV.2');
        expect(cash).toEqual(expect.objectContaining({ minor: '125050', thousands: '1', accounts: [{ accountId: 'acc-503', code: '503', label: '=Account 503', minor: '125050' }] }));
        expect(JSON.parse(JSON.stringify(c))).toEqual(c);
        const short = statementContent(buildStatements(accounts(1)), null, 'EUR', 3, [{ check: 'MONTHS', passes: false, about: ['2026-12'] }]);
        expect(short.blockerCount).toBe(1);
    });

    it('gives the next year its comparatives, and says what a correction changed', () => {
        const [first, second] = [content(25050).statements, content(26000).statements];
        expect(totalsOf(storedLeaves(first)).get('BS.ASSETS')).toBe(big(125050));
        expect(statementDifferences(first, null)).toEqual([]);
        expect(statementDifferences(first, first)).toEqual([]);
        const changed = statementDifferences(second, first);
        expect(changed).toContainEqual({ line: 'PL.RESULT', priorMinor: '25050', minor: '26000', changeMinor: '950' });
        expect(changed.map((d) => d.line)).toEqual(expect.arrayContaining(['BS.ASSETS', 'BS.C.VI', 'PL.1', 'CF.A.1', 'CF.CLOSING']));
        expect(changed.some((d) => d.line === 'BS.C.I')).toBe(false);
    });

    it('writes one row per line in either language, with the prior year only where it was given', () => {
        const p = prior({ currency: 'EUR', leaves: leaves({ 'BS.B.IV.2': 700, 'BS.C.I': 700 }) });
        const c = content(25050, p);
        const en = statementsCsv(c.statements, c.comparatives, 'EUR', 'en');
        const bg = statementsCsv(c.statements, c.comparatives, 'EUR', 'bg');
        expect(en).toContain('Balance sheet');
        expect(bg).toContain('Счетоводен баланс');
        const row = en.split(/\r?\n/).find((r) => r.includes('BS.B.IV.2')) ?? '';
        expect(row).toContain('1250.50');
        expect(row).toContain('7.00');
        const cash = en.split(/\r?\n/).find((r) => r.includes('CF.A.1')) ?? '';
        // No cash flow was filed for the prior year, so its cells are empty, never zero.
        expect(cash.endsWith('"250.50","0","",""')).toBe(true);
        expect(c.comparatives.cashFlowGiven).toBe(false);
    });
});
