/**
 * Whether a margin adds up (Infleqt Audit 8H), and how its figures are written: the rules of
 * `margin-reconcile.ts` and `margin-text.ts`, worked by hand.
 */
import type { MarginFigure, MarginFigures } from '@/lib/audit-inventory/margin';
import { reconcileMargin, type SalesFileTotals } from '@/lib/audit-inventory/margin-reconcile';
import { marginText } from '@/lib/audit-inventory/margin-text';

const figure = (lines: number, revenue: string, cost: string): MarginFigure => ({
    lines,
    revenueLines: lines,
    costedLines: lines,
    purchaseCostedLines: 0,
    quantity: String(lines),
    revenue,
    cost,
    margin: null,
});

/** Three lines: January 60 costing 40 on two lines, February 40.5 costing 30 on one; groups G1 and the lines with none. */
const FIGURES: MarginFigures = {
    all: { ...figure(3, '100.5', '70'), items: 2, groups: 2 },
    periods: [
        { ...figure(2, '60', '40'), startOn: '2025-01-01', endOn: '2025-01-31', partial: false },
        { ...figure(1, '40.5', '30'), startOn: '2025-02-01', endOn: '2025-02-28', partial: false },
    ],
    groups: [{ group: 'G1', all: figure(2, '60', '40'), periods: [] }],
    otherGroups: { groups: 1, all: figure(1, '40.5', '30') },
    listed: 2,
    filed: { lines: 3, valueLines: 3, value: '120.6', ownCostLines: 2, ownCost: '52' },
};
const FILE: SalesFileTotals = { rowsStored: 3, valueTotal: '120.600000', valueMissingRows: 0, costValueTotal: '52', costMissingRows: 1 };
const statesOf = (figures: MarginFigures, file: SalesFileTotals | null, groups: Array<string | null> | null = null) => {
    const { state, checks } = reconcileMargin(figures, { groups }, file);
    return [state, ...checks.map((one) => `${one.check} ${one.state === 'NOT_CHECKED' ? one.why : one.state}`)];
};

describe('whether a margin reconciles', () => {
    it('matches the file, the periods and the groups, compared as numbers and not as text', () => {
        expect(statesOf(FIGURES, FILE)).toEqual(['MATCH', 'LINES MATCH', 'REVENUE MATCH', 'OWN_COST MATCH', 'PERIODS MATCH', 'GROUPS MATCH']);
        const { checks } = reconcileMargin(FIGURES, { groups: null }, FILE);
        expect(checks[1]).toEqual({ check: 'REVENUE', state: 'MATCH', run: { lines: 3, amount: '120.6' }, against: { lines: 3, amount: '120.600000' } });
        expect(checks[2]).toEqual({ check: 'OWN_COST', state: 'MATCH', run: { lines: 2, amount: '52' }, against: { lines: 2, amount: '52' } });
    });

    it('differs by a millionth, and by a line', () => {
        expect(statesOf(FIGURES, { ...FILE, valueTotal: '120.600001' })).toEqual(['DIFFERS', 'LINES MATCH', 'REVENUE DIFFERS', 'OWN_COST MATCH', 'PERIODS MATCH', 'GROUPS MATCH']);
        expect(statesOf(FIGURES, { ...FILE, rowsStored: 4, valueMissingRows: 1, costMissingRows: 2 })).toEqual([
            'DIFFERS',
            'LINES DIFFERS',
            'REVENUE MATCH',
            'OWN_COST MATCH',
            'PERIODS MATCH',
            'GROUPS MATCH',
        ]);
        expect(statesOf(FIGURES, { ...FILE, costMissingRows: 0 })[3]).toBe('OWN_COST DIFFERS');
    });

    it('holds a file without costs to none on the lines', () => {
        const figures = { ...FIGURES, filed: { ...FIGURES.filed!, ownCostLines: 0, ownCost: '0' } };
        expect(statesOf(figures, { ...FILE, costValueTotal: null, costMissingRows: 3 })[3]).toBe('OWN_COST MATCH');
    });

    it('holds the periods and the groups to the whole, cost as well as revenue', () => {
        const lost = { ...FIGURES, periods: FIGURES.periods.slice(0, 1) };
        expect(statesOf(lost, FILE)).toEqual(['DIFFERS', 'LINES MATCH', 'REVENUE MATCH', 'OWN_COST MATCH', 'PERIODS DIFFERS', 'GROUPS MATCH']);
        const costly = { ...FIGURES, otherGroups: { groups: 1, all: figure(1, '40.5', '30.000001') } };
        expect(statesOf(costly, FILE)[5]).toBe('GROUPS DIFFERS');
        const none = { ...FIGURES, otherGroups: null };
        expect(statesOf(none, FILE)[5]).toBe('GROUPS DIFFERS');
    });

    it('does not hold to the file a run made before 8H, a run of some groups, or a file whose record is gone', () => {
        const { filed: _filed, ...before } = FIGURES;
        expect(statesOf(before, FILE)).toEqual(['NOT_CHECKED', 'LINES MADE_BEFORE', 'REVENUE MADE_BEFORE', 'OWN_COST MADE_BEFORE', 'PERIODS MATCH', 'GROUPS MATCH']);
        expect(statesOf(FIGURES, FILE, ['G1'])).toEqual(['NOT_CHECKED', 'LINES SOME_GROUPS', 'REVENUE SOME_GROUPS', 'OWN_COST SOME_GROUPS', 'PERIODS MATCH', 'GROUPS MATCH']);
        expect(statesOf(FIGURES, null)).toEqual(['NOT_CHECKED', 'LINES FILE_GONE', 'REVENUE FILE_GONE', 'OWN_COST FILE_GONE', 'PERIODS MATCH', 'GROUPS MATCH']);
        // Not checked never hides a difference.
        expect(statesOf({ ...before, periods: [] }, FILE)[0]).toBe('DIFFERS');
    });
});

describe('how a margin is written', () => {
    const en = marginText('en');
    const bg = marginText('bg');

    it('writes an amount to the cent, half away from zero, from its text and never a float', () => {
        expect(en.cents('0.005', 'EUR')).toBe('0.01 EUR');
        expect(en.cents('-0.005', 'EUR')).toBe('-0.01 EUR');
        expect(en.cents('0.004999', null)).toBe('0.00');
        expect(en.cents('1.005', null)).toBe('1.01');
        // Past what a float holds exactly: as a number this would be written …345.67 or …345.70.
        expect(en.cents('123456789012345.675', null)).toBe('123,456,789,012,345.68');
        expect(new Intl.NumberFormat('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(123456789012345.675)).not.toBe('123,456,789,012,345.68');
        // Bulgarian groups digits with a no-break space.
        expect(bg.cents('1234567.125', 'EUR')).toBe('1\u00a0234\u00a0567,13 EUR');
        expect(en.cents('-0', null)).toBe('0.00');
    });

    it('writes a rate in tenths of a percent, half away from zero, or why there is none', () => {
        const of = (revenue: string, margin: string | null, costed = 1) => ({ lines: 1, revenueLines: 1, costedLines: costed, revenue, margin });
        // 1/8 = 12.5%; 1/16 = 6.25% → 6.3; −1/16 → −6.3; 1/3 = 33.3%.
        expect(en.rate(of('8', '1'))).toEqual({ text: '12.5%', why: null });
        expect(en.rate(of('16', '1'))).toEqual({ text: '6.3%', why: null });
        expect(en.rate(of('16', '-1'))).toEqual({ text: '-6.3%', why: null });
        expect(en.rate(of('3', '1'))).toEqual({ text: '33.3%', why: null });
        expect(bg.rate(of('16', '1'))).toEqual({ text: '6,3%', why: null });
        expect(en.rate(of('0', '0'))).toEqual({ text: null, why: 'NO_REVENUE' });
        expect(en.rate(of('10', null, 0))).toEqual({ text: null, why: 'COST_INCOMPLETE' });
    });

    it('names a period as the page does', () => {
        expect(en.periodName('2025-04-01', 'QUARTER')).toBe('Q2 2025');
        expect(en.periodName('2025-01-01', 'YEAR')).toBe('2025');
        expect(en.periodName('2025-02-01', 'MONTH')).toBe('February 2025');
        expect(bg.periodName('2025-02-01', 'MONTH')).toMatch(/^февруари 2025/);
    });
});
