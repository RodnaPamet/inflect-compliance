/**
 * Monte Carlo engine: the sampling paths the base suite leaves out (FAIR
 * distributions with and without correlation, odd-sized Cholesky draws,
 * zero-loss and very large portfolios) and how `runSimulation` turns the
 * tenant's stored risks and correlations into the simulated set.
 */
const mockRunInTenantContext = jest.fn();
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: (...args: unknown[]) => mockRunInTenantContext(...args),
}));

import {
    choleskyDecompose,
    generateCorrelatedUniforms,
    simulatePortfolio,
    runSimulation,
    DEFAULT_ITERATIONS,
    type SimRisk,
} from '@/app-layer/usecases/monte-carlo';
import type { FairDistributions } from '@/app-layer/usecases/fair-calculator';
import { makeRequestContext } from '../helpers/make-context';

const dists: FairDistributions = {
    tef: { min: 1, mode: 2, max: 4 },
    vulnerability: { min: 0.2, mode: 0.4, max: 0.6 },
    plm: { min: 1000, mode: 5000, max: 10000 },
    slef: { min: 0, mode: 0.1, max: 0.2 },
    slm: { min: 100, mode: 500, max: 1000 },
};

const fairRisk = (id: string): SimRisk => ({ id, title: id, pointAle: 0, distributions: dists });
const pointRisk = (id: string, ale: number): SimRisk => ({ id, title: id, pointAle: ale });

describe('generateCorrelatedUniforms', () => {
    it('draws exactly n uniforms for an odd-sized factor', () => {
        const L = choleskyDecompose([
            [1, 0.5, 0.2],
            [0.5, 1, 0.3],
            [0.2, 0.3, 1],
        ]);
        let calls = 0;
        const rng = () => { calls++; return 0.37; };
        const u = generateCorrelatedUniforms(L, rng);
        expect(u).toHaveLength(3);
        // Two Box–Muller pairs (4 rng calls) cover three normals.
        expect(calls).toBe(4);
        u.forEach((v) => { expect(v).toBeGreaterThan(0); expect(v).toBeLessThan(1); });
    });
});

describe('simulatePortfolio — sampling paths', () => {
    it('uses the default config when none is given', () => {
        const r = simulatePortfolio([pointRisk('a', 100)]);
        expect(r.iterationsRun).toBe(DEFAULT_ITERATIONS);
        expect(r.correlationsDropped).toBe(false);
    });

    it('samples FAIR distributions independently and correlated', () => {
        const independent = simulatePortfolio([fairRisk('a'), fairRisk('b')], { iterations: 200, seed: 3 });
        const correlated = simulatePortfolio([fairRisk('a'), fairRisk('b')], {
            iterations: 200,
            seed: 3,
            correlationMatrix: [[1, 0.8], [0.8, 1]],
        });
        expect(independent.portfolioAle.mean).toBeGreaterThan(0);
        expect(correlated.portfolioAle.mean).toBeGreaterThan(0);
        expect(correlated.correlationsDropped).toBe(false);
        // Correlated draws co-move, so the sampled portfolio differs.
        expect(correlated.portfolioAle.mean).not.toBe(independent.portfolioAle.mean);
    });

    it('reports correlations dropped when the matrix is not positive-definite', () => {
        const r = simulatePortfolio([pointRisk('a', 10), pointRisk('b', 10)], {
            iterations: 50,
            correlationMatrix: [[1, 2], [2, 1]],
        });
        expect(r.correlationsDropped).toBe(true);
    });

    it('gives zero contribution and zero convergence for an all-zero portfolio', () => {
        const r = simulatePortfolio([pointRisk('a', 0), pointRisk('b', 0)], { iterations: 20 });
        expect(r.portfolioAle.mean).toBe(0);
        expect(r.convergenceDelta).toBe(0);
        expect(r.perRisk.map((p) => p.contribution)).toEqual([0, 0]);
    });

    it('falls back to mean-only per-risk figures above 200 risks', () => {
        const risks = Array.from({ length: 201 }, (_, i) => pointRisk(`r${i}`, 100 + i));
        const r = simulatePortfolio(risks, { iterations: 5, seed: 9 });
        expect(r.perRisk).toHaveLength(201);
        for (const p of r.perRisk) {
            expect(p.aleP50).toBe(p.aleMean);
            expect(p.aleP90).toBe(p.aleMean);
            expect(p.aleP95).toBe(p.aleMean);
        }
    });
});

interface RiskRow {
    id: string;
    title: string;
    fairAle: number | null;
    sleAmount: number | null;
    aroAmount: number | null;
    fairInputsJson: unknown;
}
interface PairRow { riskAId: string; riskBId: string; coefficient: number }

function wireDb(risks: RiskRow[], pairs: PairRow[]) {
    const create = jest.fn(async (args: { data: Record<string, unknown> }) => ({ id: 'run-1', ...args.data }));
    const pairRead = jest.fn(async () => pairs);
    const db = {
        risk: { findMany: jest.fn(async () => risks) },
        riskCorrelation: { findMany: pairRead },
        riskSimulationRun: { create },
    };
    mockRunInTenantContext.mockImplementation(async (_ctx: unknown, fn: (d: typeof db) => unknown) => fn(db));
    return { create, pairRead };
}

const row = (id: string, over: Partial<RiskRow> = {}): RiskRow => ({
    id, title: `Risk ${id}`, fairAle: null, sleAmount: null, aroAmount: null, fairInputsJson: null, ...over,
});

describe('runSimulation — loading the tenant portfolio', () => {
    beforeEach(() => mockRunInTenantContext.mockReset());

    it('simulates only quantified risks and reads FAIR inputs only when all five factors are present', async () => {
        const { create } = wireDb(
            [
                row('point', { fairAle: 1000 }),
                row('legacy', { sleAmount: 200, aroAmount: 2 }),
                row('fair', { fairInputsJson: dists }),
                row('partial', { fairInputsJson: { tef: dists.tef, plm: dists.plm } }),
                row('badmin', { fairInputsJson: { ...dists, slm: { min: 'x' } } }),
                row('scalar', { fairInputsJson: 'not-an-object' }),
                row('none'),
            ],
            [],
        );
        const out = await runSimulation(makeRequestContext('EDITOR'), { iterations: 10, seed: 1 });
        expect(out.runId).toBe('run-1');
        expect(out.perRisk.map((p) => p.riskId).sort()).toEqual(['fair', 'legacy', 'point']);
        const data = create.mock.calls[0][0].data;
        expect(data.seed).toBe(1);
        expect(data.correlationsDropped).toBe(false);
        expect(data.triggeredBy).toBe('manual');
    });

    it('reads no correlations when nothing is quantified, and records a null seed by default', async () => {
        const { create, pairRead } = wireDb([row('none')], []);
        const out = await runSimulation(makeRequestContext('EDITOR'));
        expect(out.perRisk).toEqual([]);
        expect(pairRead).not.toHaveBeenCalled();
        expect(create.mock.calls[0][0].data.seed).toBeNull();
    });

    it('applies stored correlations, ignoring zero coefficients and pairs outside the portfolio', async () => {
        const { pairRead } = wireDb(
            [row('a', { fairAle: 100 }), row('b', { fairAle: 100 }), row('c', { fairAle: 100 })],
            [
                { riskAId: 'a', riskBId: 'b', coefficient: 0.5 },
                { riskAId: 'a', riskBId: 'c', coefficient: 0 },
                { riskAId: 'a', riskBId: 'gone', coefficient: 0.9 },
            ],
        );
        const out = await runSimulation(makeRequestContext('EDITOR'), { iterations: 20, seed: 2 });
        expect(pairRead).toHaveBeenCalledTimes(1);
        expect(out.correlationsDropped).toBe(false);
        // Same draw with no correlation at all gives a different figure.
        wireDb([row('a', { fairAle: 100 }), row('b', { fairAle: 100 }), row('c', { fairAle: 100 })], []);
        const plain = await runSimulation(makeRequestContext('EDITOR'), { iterations: 20, seed: 2 });
        expect(out.portfolioAle.mean).not.toBe(plain.portfolioAle.mean);
    });

    it('treats a portfolio whose only pairs carry zero coefficients as independent', async () => {
        wireDb([row('a', { fairAle: 100 }), row('b', { fairAle: 100 })], [
            { riskAId: 'a', riskBId: 'b', coefficient: 0 },
        ]);
        const viaZero = await runSimulation(makeRequestContext('EDITOR'), { iterations: 20, seed: 4 });
        wireDb([row('a', { fairAle: 100 }), row('b', { fairAle: 100 })], []);
        const viaNone = await runSimulation(makeRequestContext('EDITOR'), { iterations: 20, seed: 4 });
        expect(viaZero.portfolioAle.mean).toBe(viaNone.portfolioAle.mean);
    });

    it('skips the stored-matrix read above 500 risks', async () => {
        const many = Array.from({ length: 501 }, (_, i) => row(`r${i}`, { fairAle: 10 }));
        const { pairRead } = wireDb(many, []);
        await runSimulation(makeRequestContext('EDITOR'), { iterations: 1, seed: 1 });
        expect(pairRead).not.toHaveBeenCalled();
    });

    it('lets an explicit matrix win over the stored correlations', async () => {
        const { pairRead } = wireDb([row('a', { fairAle: 100 })], []);
        await runSimulation(makeRequestContext('EDITOR'), { iterations: 5, correlationMatrix: [[1]] });
        expect(pairRead).not.toHaveBeenCalled();
    });
});
