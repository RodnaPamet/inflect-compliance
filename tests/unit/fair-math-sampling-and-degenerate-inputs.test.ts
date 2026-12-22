/**
 * FAIR math at its edges: a vulnerability with no capability and no
 * control strength, the default ±20% PERT spread, a degenerate PERT range
 * sampling its mode, and enough seeded Monte Carlo draws to exercise the
 * gamma sampler's second acceptance test while staying inside the bounds.
 */
import {
    computeVulnerability,
    pointToPert,
    sampleFairALE,
    seededRng,
    computeFairALE,
    type FairDistributions,
} from '@/lib/fair-math';

describe('computeVulnerability', () => {
    it('is 0 when neither capability nor control strength is positive', () => {
        expect(computeVulnerability(0, 0)).toBe(0);
        expect(computeVulnerability(-1, -3)).toBe(0);
    });

    it('is 1 when the threat has capability and the controls have none', () => {
        expect(computeVulnerability(0.5, 0)).toBe(1);
    });
});

describe('pointToPert', () => {
    it('spreads ±20% around the point by default', () => {
        expect(pointToPert(100)).toEqual({ min: 80, mode: 100, max: 120 });
    });
});

describe('sampleFairALE', () => {
    it('samples a degenerate range as its mode, giving the point ALE exactly', () => {
        const point = { min: 2, mode: 2, max: 2 };
        const d: FairDistributions = {
            tef: point,
            vulnerability: { min: 0.5, mode: 0.5, max: 0.5 },
            plm: { min: 1000, mode: 1000, max: 1000 },
            slef: { min: 0.1, mode: 0.1, max: 0.1 },
            slm: { min: 500, mode: 500, max: 500 },
        };
        const rng = jest.fn(() => 0.5);
        expect(sampleFairALE(d, rng)).toBe(computeFairALE({ tef: 2, vulnerability: 0.5, plm: 1000, slef: 0.1, slm: 500 }));
        expect(rng).not.toHaveBeenCalled();
    });

    it('keeps every seeded draw within the ALE the range bounds allow', () => {
        const d: FairDistributions = {
            tef: { min: 0.1, mode: 1, max: 10 },
            vulnerability: { min: 0, mode: 0.3, max: 1 },
            plm: { min: 1000, mode: 5000, max: 50000 },
            slef: { min: 0, mode: 0.2, max: 1 },
            slm: { min: 0, mode: 2000, max: 20000 },
        };
        const upper = computeFairALE({ tef: 10, vulnerability: 1, plm: 50000, slef: 1, slm: 20000 });
        const rng = seededRng(42);
        const draws = Array.from({ length: 2000 }, () => sampleFairALE(d, rng));
        for (const ale of draws) {
            expect(Number.isFinite(ale)).toBe(true);
            expect(ale).toBeGreaterThanOrEqual(0);
            expect(ale).toBeLessThanOrEqual(upper);
        }
        expect(new Set(draws).size).toBeGreaterThan(1900);
    });

    it('is reproducible for one seed', () => {
        const d: FairDistributions = {
            tef: { min: 0.1, mode: 1, max: 10 },
            vulnerability: { min: 0, mode: 0.3, max: 1 },
            plm: { min: 1000, mode: 5000, max: 50000 },
            slef: { min: 0, mode: 0.2, max: 1 },
            slm: { min: 0, mode: 2000, max: 20000 },
        };
        const a = seededRng(7);
        const b = seededRng(7);
        expect(Array.from({ length: 50 }, () => sampleFairALE(d, a))).toEqual(
            Array.from({ length: 50 }, () => sampleFairALE(d, b)),
        );
    });
});
