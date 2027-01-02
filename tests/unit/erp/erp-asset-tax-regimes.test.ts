/** The tax asset threshold of 2027, the double rate for artificial intelligence and electric cars (Inflect Business P35.3). */
import { taxAssetFromMinor, taxTermsFor, type TaxTermsInput } from '@/lib/erp/assets/tax-ruleset';

const asset = (change: Partial<TaxTermsInput>): TaxTermsInput => ({ category: 'IV', statedBp: null, regime: 'ORDINARY', acquiredOn: '2027-03-01', inServiceOn: '2027-03-10', firstPeriod: '2027-03', ...change });

it('is a tax asset from 357.90 before 2027 and from 1,000 after', () => {
    expect([taxAssetFromMinor('2026-12-31'), taxAssetFromMinor('2027-01-01')]).toEqual([35_790, 100_000]);
});

describe('the double rate for artificial intelligence', () => {
    it('doubles the category to at most the whole value, and ends with 2029', () => {
        expect(taxTermsFor(asset({ regime: 'AI_DOUBLE' }))).toEqual({ regime: 'AI_DOUBLE', rateBp: 10_000, throughPeriod: '2029-12', laterRateBp: 5000 });
        expect(taxTermsFor(asset({ regime: 'AI_DOUBLE', category: 'VII' }))).toMatchObject({ rateBp: 3000, laterRateBp: 1500 });
    });
    it('has no end when the stated rate is one the category allows anyway', () => {
        expect(taxTermsFor(asset({ regime: 'AI_DOUBLE', statedBp: 4000 }))).toEqual({ regime: 'AI_DOUBLE', rateBp: 4000, throughPeriod: null, laterRateBp: null });
    });
    it.each([
        ['acquired in 2026', { acquiredOn: '2026-12-31' }],
        ['in use before 2027', { inServiceOn: '2026-12-31' }],
        ['first charged in 2030', { firstPeriod: '2030-01' }],
    ])('is not for one %s', (_name, change) => {
        expect(taxTermsFor(asset({ regime: 'AI_DOUBLE', ...change }))).toEqual({ refused: 'REGIME_NOT_FOR_IT', capBp: 5000 });
    });
    it('goes no higher than twice the rate', () => {
        expect(taxTermsFor(asset({ regime: 'AI_DOUBLE', category: 'VII', statedBp: 3001 }))).toEqual({ refused: 'RATE_ABOVE_CAP', capBp: 3000 });
    });
});

describe('an electric car', () => {
    const car = (change: Partial<TaxTermsInput> = {}) => asset({ category: 'V', regime: 'ELECTRIC_CAR', ...change });
    it('is written off at up to 50%, and keeps the rate', () => {
        expect(taxTermsFor(car())).toEqual({ regime: 'ELECTRIC_CAR', rateBp: 5000, throughPeriod: null, laterRateBp: null });
        expect(taxTermsFor(car({ acquiredOn: '2026-01-01' }))).toMatchObject({ rateBp: 5000 });
    });
    it('is one bought from 2026 on, and a car', () => {
        expect(taxTermsFor(car({ acquiredOn: '2025-12-31' }))).toEqual({ refused: 'REGIME_NOT_FOR_IT', capBp: 2500 });
        expect(taxTermsFor(car({ category: 'IV' }))).toHaveProperty('refused', 'REGIME_NOT_FOR_IT');
        expect(taxTermsFor(car({ regime: 'ORDINARY', statedBp: 5000 }))).toEqual({ refused: 'RATE_ABOVE_CAP', capBp: 2500 });
    });
});
