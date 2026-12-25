/** How a fixed asset loses value: the pure schedules (Inflect Business P18.1). */
import {
    addPeriods, amountDue, chargedAfter, firstBookPeriod, firstTaxPeriod, forecastAfter, periodsThrough, splitByShares, writtenOffThrough, type AssetSchedule,
} from '@/lib/erp/assets/depreciation';
import { ASSET_TAX_RULESET, TAX_ASSET_CATEGORIES, taxRateFor } from '@/lib/erp/assets/tax-ruleset';

const book = (over: Partial<AssetSchedule> = {}): AssetSchedule => ({
    purpose: 'BOOK', revision: 1, depreciableMinor: 120_000, residualMinor: 0, lifeMonths: 12, annualRateBp: null, priorMinor: 0, firstPeriod: '2026-02', ...over,
});
const tax = (over: Partial<AssetSchedule> = {}): AssetSchedule => ({
    purpose: 'TAX', revision: 1, depreciableMinor: 120_000, residualMinor: 0, lifeMonths: null, annualRateBp: 5000, priorMinor: 0, firstPeriod: '2026-01', ...over,
});
/** Charge month by month and return what each month took. */
function run(schedules: AssetSchedule[], purpose: 'BOOK' | 'TAX', cost: number, from: string, months: number, done = 0): number[] {
    const out: number[] = [];
    let charged = done;
    for (let i = 0; i < months; i += 1) {
        const due = amountDue(schedules, purpose, cost, addPeriods(from, i), charged);
        charged += due;
        out.push(due);
    }
    return out;
}

describe('months', () => {
    it('counts across years', () => {
        expect(addPeriods('2026-11', 3)).toBe('2027-02');
        expect(addPeriods('2026-01', -1)).toBe('2025-12');
        expect(periodsThrough('2026-11', '2027-02')).toBe(4);
        expect(periodsThrough('2026-11', '2026-10')).toBe(0);
    });
    it('starts accounting the month after and tax in the month of service', () => {
        expect(firstBookPeriod('2026-12-31')).toBe('2027-01');
        expect(firstTaxPeriod('2026-12-31')).toBe('2026-12');
        expect(firstTaxPeriod('2026-12-31', 'MONTH_AFTER_IN_SERVICE')).toBe('2027-01');
    });
});

describe('the accounting schedule', () => {
    it('charges €100 a month for €1,200 over twelve full months, then nothing', () => {
        expect(run([book()], 'BOOK', 120_000, '2026-02', 14)).toEqual([...Array(12).fill(10_000), 0, 0]);
        expect(chargedAfter(book(), 120_000, 0)).toBe(0);
    });
    it('charges €200 a month for €12,000 over sixty months', () => {
        const s = book({ depreciableMinor: 1_200_000, lifeMonths: 60 });
        const months = run([s], 'BOOK', 1_200_000, '2026-02', 60);
        expect(new Set(months)).toEqual(new Set([20_000]));
        expect(months.reduce((a, b) => a + b, 0)).toBe(1_200_000);
    });
    it('never drifts: an uneven amount is used up exactly in the last month', () => {
        const months = run([book({ depreciableMinor: 10_000, lifeMonths: 7 })], 'BOOK', 10_000, '2026-02', 7);
        expect(months.reduce((a, b) => a + b, 0)).toBe(10_000);
        expect(Math.max(...months) - Math.min(...months)).toBeLessThanOrEqual(1);
    });
    it('gives nothing before the first month and nothing twice', () => {
        expect(writtenOffThrough([book()], 'BOOK', 120_000, '2026-01')).toBeNull();
        expect(amountDue([book()], 'BOOK', 120_000, '2026-03', 20_000)).toBe(0);
    });
    it('catches up what was missed in one amount', () => {
        expect(amountDue([book()], 'BOOK', 120_000, '2026-05', 0)).toBe(40_000);
    });
    it('continues from a new revision', () => {
        const next = book({ revision: 2, priorMinor: 30_000, depreciableMinor: 90_000, lifeMonths: 3, firstPeriod: '2026-05' });
        expect(run([book(), next], 'BOOK', 120_000, '2026-02', 7)).toEqual([10_000, 10_000, 10_000, 30_000, 30_000, 30_000, 0]);
    });
});

describe('the tax schedule', () => {
    it('charges the annual rate on the cost until the cost is used up', () => {
        const months = run([tax()], 'TAX', 120_000, '2026-01', 26);
        expect(months.slice(0, 24)).toEqual(Array(24).fill(5_000));
        expect(months.slice(24)).toEqual([0, 0]);
    });
    it('keeps the rate on the cost when some was written off before', () => {
        const s = tax({ priorMinor: 100_000, depreciableMinor: 20_000 });
        expect(run([s], 'TAX', 120_000, '2026-01', 5, 100_000)).toEqual([5_000, 5_000, 5_000, 5_000, 0]);
    });
    it('refuses a rate above the category\'s cap', () => {
        expect(taxRateFor('IV', null)).toEqual({ rateBp: 5000 });
        expect(taxRateFor('II', 2000)).toEqual({ rateBp: 2000 });
        expect(taxRateFor('II', 3001)).toMatchObject({ refused: 'RATE_ABOVE_CAP', capBp: 3000 });
        expect(taxRateFor('VI', null)).toMatchObject({ refused: 'RATE_REQUIRED' });
        expect(taxRateFor('I', 0)).toMatchObject({ refused: 'RATE_INVALID' });
    });
    it('covers every category and says nobody has reviewed it', () => {
        expect(ASSET_TAX_RULESET.status).toBe('NOT_REVIEWED');
        for (const c of TAX_ASSET_CATEGORIES) expect(ASSET_TAX_RULESET.maxAnnualRateBp[c]).toBeGreaterThan(0);
    });
});

describe('the forecast', () => {
    it('adds up to what is left', () => {
        const f = forecastAfter([book()], 'BOOK', 120_000, '2026-04', 30_000, 100);
        expect(f.truncated).toBe(false);
        expect(f.months).toHaveLength(9);
        expect(f.months[0]).toEqual({ periodCode: '2026-05', amountMinor: 10_000, cumulativeMinor: 40_000 });
        expect(f.months[8].cumulativeMinor).toBe(120_000);
    });
    it('starts at the first month of a schedule still to begin, and says when it is cut', () => {
        const f = forecastAfter([book({ firstPeriod: '2027-01' })], 'BOOK', 120_000, '2026-01', 0, 5);
        expect(f.months[0].periodCode).toBe('2027-01');
        expect(f.months).toHaveLength(5);
        expect(f.truncated).toBe(true);
    });
});

describe('shares', () => {
    const share = (shareBp: number, costCenter: string) => ({ costCenter, department: null, shareBp });
    it('place every cent once, the largest remainder first', () => {
        expect(splitByShares(100, [share(3333, 'A'), share(3333, 'B'), share(3334, 'C')])).toEqual([33, 33, 34]);
        expect(splitByShares(1, [share(5000, 'A'), share(5000, 'B')])).toEqual([1, 0]);
        expect(splitByShares(10_001, [share(2500, 'A'), share(7500, 'B')])).toEqual([2500, 7501]);
    });
});
