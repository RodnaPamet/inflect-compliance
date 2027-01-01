/**
 * The points a margin's trend draws (Infleqt Audit 8c): one per period of the run, the rate of
 * each series its stored margin over its stored revenue, and a gap, never a zero, where a group
 * sold nothing or a period has no whole margin.
 */
import { rateOf, trendPoints } from '@/app/t/[tenantSlug]/(app)/audits/profitability/[runId]/MarginTrends';
import type { MarginFigures } from '@/lib/audit-inventory/margin';

const figure = (revenue: string, margin: string | null, lines = 1) => ({ lines, revenueLines: lines, costedLines: margin === null ? 0 : lines, purchaseCostedLines: 0, quantity: '1', revenue, cost: margin === null ? '0' : String(Number(revenue) - Number(margin)), margin });

const figures: MarginFigures = {
    all: { ...figure('250', null, 4), items: 3, groups: 2 },
    periods: [
        { startOn: '2025-01-01', endOn: '2025-01-31', partial: false, ...figure('100', '25') },
        { startOn: '2025-02-01', endOn: '2025-02-28', partial: false, ...figure('150', null) },
        { startOn: '2025-03-01', endOn: '2025-03-31', partial: true, ...figure('0', '0') },
    ],
    groups: [
        { group: 'G1', items: 2, all: figure('180', '45'), periods: [{ startOn: '2025-01-01', ...figure('80', '20') }, { startOn: '2025-02-01', ...figure('100', '25') }] },
        { group: null, items: 1, all: figure('70', null), periods: [{ startOn: '2025-02-01', ...figure('50', null) }] },
    ],
    otherGroups: null,
    listed: 3,
};

describe('the trend of a margin', () => {
    it('draws a rate per period for all the sales and each group, and leaves a gap where there is none', () => {
        const points = trendPoints(figures, figures.groups);
        expect(points.map(({ date }) => date.toISOString().slice(0, 10))).toEqual(['2025-01-01', '2025-02-01', '2025-03-01']);
        expect(points.map(({ values }) => values)).toEqual([
            { all: 25, g0: 25, g1: null },
            { all: null, g0: 25, g1: null },
            { all: null, g0: null, g1: null },
        ]);
    });

    it('gives a rate only where every line has a revenue and a cost, and revenue is more than nothing', () => {
        expect(rateOf(figure('200', '-30'))).toBe(-15);
        expect(rateOf(figure('200', null))).toBeNull();
        expect(rateOf(figure('0', '0'))).toBeNull();
        expect(rateOf(undefined)).toBeNull();
    });
});
