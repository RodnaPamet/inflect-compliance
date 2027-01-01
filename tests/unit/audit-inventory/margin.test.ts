/** The pure rules of a margin (Infleqt Audit 8a) and its exceptions (8b), worked by hand. */
import { MARGIN_LISTED_MAX, marginMove, marginPercent, periodEndOf, periodStartOf, periodsBetween, thinShortfall, whyNoMargin, withoutVat } from '@/lib/audit-inventory/margin';
import { RESULTS_LISTED_MAX } from '@/lib/audit-inventory/runs';

const whole = { lines: 3, revenueLines: 3, costedLines: 3 };

describe('margin as a part of revenue', () => {
    it('is in tenths of a percent, half away from zero', () => {
        expect(marginPercent({ ...whole, revenue: '64', margin: '24' })).toEqual({ percent: '37.5', why: null });
        // 1 of 3 is 33.33…%; 2 of 3 is 66.66…%, which rounds up.
        expect(marginPercent({ ...whole, revenue: '3', margin: '1' }).percent).toBe('33.3');
        expect(marginPercent({ ...whole, revenue: '3', margin: '2' }).percent).toBe('66.7');
        expect(marginPercent({ ...whole, revenue: '3', margin: '-2' }).percent).toBe('-66.7');
        // 0.05% is half a tenth, and goes away from zero either way.
        expect(marginPercent({ ...whole, revenue: '2000', margin: '1' }).percent).toBe('0.1');
        expect(marginPercent({ ...whole, revenue: '2000', margin: '-1' }).percent).toBe('-0.1');
        expect(marginPercent({ ...whole, revenue: '10', margin: '0' }).percent).toBe('0.0');
    });

    it('is not given without every line, nor on no sales', () => {
        expect(marginPercent({ ...whole, costedLines: 2, revenue: '10', margin: null })).toEqual({ percent: null, why: 'COST_INCOMPLETE' });
        expect(marginPercent({ ...whole, revenueLines: 2, revenue: '10', margin: null })).toEqual({ percent: null, why: 'REVENUE_INCOMPLETE' });
        expect(marginPercent({ ...whole, revenue: '0', margin: '-5' })).toEqual({ percent: null, why: 'NO_REVENUE' });
        expect(marginPercent({ ...whole, revenue: '-10', margin: '-2' })).toEqual({ percent: null, why: 'NO_REVENUE' });
        expect(whyNoMargin({ ...whole, revenue: '1' })).toBeNull();
    });
});

describe('revenue without VAT', () => {
    it('divides once, to whole millionths, half away from zero', () => {
        expect(withoutVat('12', '20')).toBe('10');
        expect(withoutVat('0.07', '20')).toBe('0.058333');
        expect(withoutVat('-0.07', '20')).toBe('-0.058333');
        // 0.000009 / 1.2 is 0.0000075: half a millionth, away from zero.
        expect(withoutVat('0.000009', '20')).toBe('0.000008');
        expect(withoutVat('-0.000009', '20')).toBe('-0.000008');
        expect(withoutVat('5', '9.5')).toBe('4.56621');
        expect(withoutVat('5', null)).toBe('5');
    });
});

describe('periods', () => {
    it('start and end where the calendar says', () => {
        expect(periodStartOf('2024-02-29', 'MONTH')).toBe('2024-02-01');
        expect(periodEndOf('2024-02-01', 'MONTH')).toBe('2024-02-29');
        expect(periodStartOf('2025-08-15', 'QUARTER')).toBe('2025-07-01');
        expect(periodEndOf('2025-07-01', 'QUARTER')).toBe('2025-09-30');
        expect(periodStartOf('2025-08-15', 'YEAR')).toBe('2025-01-01');
        expect(periodEndOf('2025-01-01', 'YEAR')).toBe('2025-12-31');
    });

    it('cover the days, the first and last said to be partial when they run past them', () => {
        expect(periodsBetween('2025-01-15', '2025-03-31', 'MONTH')).toEqual([
            { startOn: '2025-01-01', endOn: '2025-01-31', partial: true },
            { startOn: '2025-02-01', endOn: '2025-02-28', partial: false },
            { startOn: '2025-03-01', endOn: '2025-03-31', partial: false },
        ]);
        expect(periodsBetween('2025-01-01', '2025-12-31', 'QUARTER').map(({ partial }) => partial)).toEqual([false, false, false, false]);
        expect(periodsBetween('2024-07-01', '2025-06-30', 'YEAR')).toEqual([
            { startOn: '2024-01-01', endOn: '2024-12-31', partial: true },
            { startOn: '2025-01-01', endOn: '2025-12-31', partial: true },
        ]);
    });
});

describe('the exceptions of a margin, by hand (8b)', () => {
    it('says how far a margin falls short of the thin share, and nothing for a loss or none', () => {
        expect(thinShortfall('100', '3', '5')).toBe('2');
        expect(thinShortfall('100', '5', '5')).toBeNull();
        expect(thinShortfall('10', '0', '5')).toBe('0.5');
        expect(thinShortfall('10', '-1', '5')).toBeNull();
        expect(thinShortfall('0', '0', '5')).toBeNull();
        // 3.5% of 0.07 is 0.00245; less the margin of 0.001, 0.00145, half away from zero at the millionth.
        expect(thinShortfall('0.07', '0.001', '3.5')).toBe('0.00145');
    });

    it('measures a move of the rate, and the margin it made against the earlier rate', () => {
        expect(marginMove({ revenue: '100', margin: '40' }, { revenue: '50', margin: '10' }, '10')).toEqual({ sharp: true, shortfall: '-10' });
        expect(marginMove({ revenue: '100', margin: '50' }, { revenue: '100', margin: '40' }, '10')).toEqual({ sharp: true, shortfall: '-10' });
        expect(marginMove({ revenue: '100', margin: '50' }, { revenue: '100', margin: '41' }, '10')).toEqual({ sharp: false, shortfall: '-9' });
        // A third of 10 is 3.333333…, so 3.333333 would be made; 7 was, 3.666667 more.
        expect(marginMove({ revenue: '3', margin: '1' }, { revenue: '10', margin: '7' }, '10')).toEqual({ sharp: true, shortfall: '3.666667' });
        expect(marginMove({ revenue: '100', margin: null }, { revenue: '100', margin: '40' }, '10')).toBeNull();
        expect(marginMove({ revenue: '0', margin: '0' }, { revenue: '100', margin: '40' }, '10')).toBeNull();
    });

    it('keeps as many of each exception as a run keeps of anything', () => {
        expect(MARGIN_LISTED_MAX).toBe(RESULTS_LISTED_MAX);
    });
});
