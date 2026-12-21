/**
 * The pure rules of ERP books (P14.2): period bounds and currency, the policy
 * timeline, the content hash and the fixed lev conversion.
 */
import {
    bgnMinorToEurMinor,
    isCalendarDay,
    isKnownTimeZone,
    nextPeriodCode,
    periodBounds,
    policyContentHash,
    policyInForce,
} from '@/lib/erp/books';

describe('ERP book rules', () => {
    it('bounds a month and keeps it in the currency of its time', () => {
        expect(periodBounds('2025-12')).toEqual({ periodCode: '2025-12', startsOn: '2025-12-01', endsOn: '2025-12-31', currency: 'BGN' });
        expect(periodBounds('2026-01').currency).toBe('EUR');
        expect(periodBounds('2028-02').endsOn).toBe('2028-02-29');
        expect(nextPeriodCode('2025-12')).toBe('2026-01');
        expect(() => periodBounds('2026-13')).toThrow();
    });

    it('accepts only real days and known zones', () => {
        expect(isCalendarDay('2026-02-29')).toBe(false);
        expect(isCalendarDay('2028-02-29')).toBe(true);
        expect(isKnownTimeZone('Europe/Sofia')).toBe(true);
        expect(isKnownTimeZone('Mars/Olympus')).toBe(false);
    });

    it('reads the approved revision in force on a day, never a draft or a later one', () => {
        const timeline = [
            { id: 'a', status: 'APPROVED', effectiveFrom: '2025-01-01' },
            { id: 'b', status: 'APPROVED', effectiveFrom: '2026-01-01' },
            { id: 'c', status: 'DRAFT', effectiveFrom: '2026-02-01' },
            { id: 'd', status: 'REJECTED', effectiveFrom: '2025-06-01' },
        ];
        expect(policyInForce(timeline, '2024-12-31')).toBeNull();
        expect(policyInForce(timeline, '2025-07-01')?.id).toBe('a');
        expect(policyInForce(timeline, '2026-01-01')?.id).toBe('b');
        expect(policyInForce(timeline, '2026-03-01')?.id).toBe('b');
    });

    it('hashes one set of series one way, whatever their order', () => {
        const base = { bookId: 'b1', revision: 1, effectiveFrom: '2026-01-01', vatStatus: 'REGISTERED' as const, conversionRule: 'BGN_EUR_FIXED/1', timeZone: 'Europe/Sofia' };
        const x = policyContentHash({ ...base, documentSeries: [{ documentKind: 'A', prefix: '', nextNumber: 1 }, { documentKind: 'B', prefix: 'X', nextNumber: 5 }] });
        const y = policyContentHash({ ...base, documentSeries: [{ documentKind: 'B', prefix: 'X', nextNumber: 5 }, { documentKind: 'A', prefix: '', nextNumber: 1 }] });
        expect(x).toBe(y);
        expect(policyContentHash({ ...base, vatStatus: 'NOT_REGISTERED', documentSeries: [] })).not.toBe(policyContentHash({ ...base, documentSeries: [] }));
    });

    it('converts lev to euro at the fixed rate, half away from zero', () => {
        expect(bgnMinorToEurMinor(BigInt(195583))).toBe(BigInt(100000));
        expect(bgnMinorToEurMinor(BigInt(100))).toBe(BigInt(51)); // 0.5113 → 0.51
        expect(bgnMinorToEurMinor(BigInt(-100))).toBe(BigInt(-51));
        expect(bgnMinorToEurMinor(BigInt(1))).toBe(BigInt(1)); // 0.511 cent → 1 cent
        expect(bgnMinorToEurMinor(BigInt(0))).toBe(BigInt(0));
    });
});
