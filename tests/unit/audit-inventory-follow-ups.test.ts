/**
 * What an exception of the inventory work is, to be raised as a finding or a request
 * (Infleqt Audit 7f): pure rules the usecase and the pages share.
 */
import { FOLLOW_UPS_PER_ACT, RAISABLE_OUTCOMES, isRaisableLine, keyOf } from '@/lib/audit-inventory/follow-ups';
import { AGEING_OUTCOMES } from '@/lib/audit-inventory/ageing';
import { COMPARISON_OUTCOMES } from '@/lib/audit-inventory/count-comparison';
import { VALUATION_OUTCOMES } from '@/lib/audit-inventory/valuation';

describe('a line of a test count', () => {
    it('is raised when it shows a difference, either way, or could not be counted', () => {
        expect(isRaisableLine({ state: 'COUNTED', difference: '-32.5' })).toBe(true);
        expect(isRaisableLine({ state: 'COUNTED', difference: '6.9' })).toBe(true);
        expect(isRaisableLine({ state: 'NOT_COUNTED', difference: null })).toBe(true);
    });

    it('is not raised when it agrees, however the nought is written, or has no answer', () => {
        for (const difference of ['0', '0.000', '-0']) expect(isRaisableLine({ state: 'COUNTED', difference })).toBe(false);
        expect(isRaisableLine({ state: 'TO_COUNT', difference: null })).toBe(false);
        expect(isRaisableLine({ state: 'WITHDRAWN', difference: null })).toBe(false);
    });
});

describe('a row of a calculation', () => {
    it('is raised only for what its procedure finds, never for what it could not test', () => {
        expect(RAISABLE_OUTCOMES.VALUATION).toEqual(['ABOVE_SELLING_PRICE', 'ABOVE_LAST_PURCHASE', 'DOES_NOT_MULTIPLY']);
        expect(RAISABLE_OUTCOMES.AGEING).toEqual(['OBSOLETE', 'SLOW', 'MANY_YEARS_OF_STOCK']);
        expect(RAISABLE_OUTCOMES.COUNT_COMPARISON).toEqual(['SHORTAGE', 'SURPLUS']);
        const all = Object.values(RAISABLE_OUTCOMES).flat();
        for (const left of ['NOT_TESTED', 'MARKED', 'NOT_COMPARED_WITH_PURCHASE', 'EQUAL', 'NOT_COMPARED']) expect(all).not.toContain(left);
        // Each is an outcome of its own procedure, and no two procedures share a name.
        expect(RAISABLE_OUTCOMES.VALUATION.every((one) => (VALUATION_OUTCOMES as readonly string[]).includes(one))).toBe(true);
        expect(RAISABLE_OUTCOMES.AGEING.every((one) => (AGEING_OUTCOMES as readonly string[]).includes(one))).toBe(true);
        expect(RAISABLE_OUTCOMES.COUNT_COMPARISON.every((one) => (COMPARISON_OUTCOMES as readonly string[]).includes(one))).toBe(true);
        expect(new Set(all).size).toBe(all.length);
    });
});

it('gives one exception one key, and two different ones two', () => {
    expect(keyOf({ source: 'COUNT_LINE', countId: 'c-1', lineId: 'l-1' })).toBe('line:c-1:l-1');
    expect(keyOf({ source: 'RESULT', runId: 'r-1', outcome: 'SLOW', rank: 2 })).toBe('result:r-1:SLOW:2');
    expect(keyOf({ source: 'RESULT', runId: 'r-1', outcome: 'SLOW', rank: 2 })).not.toBe(keyOf({ source: 'RESULT', runId: 'r-1', outcome: 'SLOW', rank: 3 }));
    expect(FOLLOW_UPS_PER_ACT).toBe(50);
});
