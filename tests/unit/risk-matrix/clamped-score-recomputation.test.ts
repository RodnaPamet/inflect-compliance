/**
 * Correcting risk scores that were clamped to 5x5: the product is recomputed
 * from the row's own likelihood and impact on the tenant's grid, each change
 * is written with its ledger event, and a dry run writes nothing.
 */
import {
    findClampedScores,
    recomputeClampedRiskScores,
    type RecomputeClient,
} from '@/lib/risk-matrix/recompute-clamped-scores';

type Risk = Awaited<ReturnType<RecomputeClient['risk']['findMany']>>[number];

function risk(id: string, over: Partial<Risk> = {}): Risk {
    return {
        id,
        tenantId: 'six',
        likelihood: null,
        impact: null,
        inherentScore: null,
        residualLikelihood: null,
        residualImpact: null,
        residualScore: null,
        ...over,
    };
}

function client(risks: Risk[], failFor: readonly string[] = []) {
    const updates: unknown[] = [];
    const events: unknown[] = [];
    const reads: Array<Record<string, unknown>> = [];
    let transactions = 0;
    const db: RecomputeClient = {
        riskMatrixConfig: {
            findMany: async () => [{ tenantId: 'six', likelihoodLevels: 6, impactLevels: 6 }],
        },
        risk: {
            findMany: async (args) => {
                const a = args as { take: number; cursor?: { id: string }; skip?: number };
                reads.push(args as Record<string, unknown>);
                const from = a.cursor ? risks.findIndex((r) => r.id === a.cursor?.id) + (a.skip ?? 0) : 0;
                return risks.slice(from, from + a.take);
            },
            update: async (args) => {
                const { where } = args as { where: { id: string } };
                if (failFor.includes(where.id)) throw new Error('row refused');
                updates.push(args);
            },
        },
        riskScoreEvent: {
            create: async (args) => {
                events.push(args);
            },
        },
        $transaction: async (fn) => {
            transactions += 1;
            return fn(db);
        },
    };
    return { db, updates, events, reads, transactions: () => transactions };
}

const both = risk('r1', {
    likelihood: 6,
    impact: 6,
    inherentScore: 25,
    residualLikelihood: 6,
    residualImpact: 2,
    residualScore: 10,
});

describe('finding them', () => {
    it('finds a score its own dimensions disagree with, inherent and residual, on the tenant’s grid', async () => {
        await expect(findClampedScores(client([both]).db)).resolves.toEqual([
            { riskId: 'r1', tenantId: 'six', kind: 'INHERENT', likelihood: 6, impact: 6, from: 25, to: 36 },
            { riskId: 'r1', tenantId: 'six', kind: 'RESIDUAL', likelihood: 6, impact: 2, from: 10, to: 12 },
        ]);
    });

    it('leaves alone a right score, a row with a missing dimension or score, and a tenant on the default 5x5 grid', async () => {
        const { db } = client([
            risk('ok', { likelihood: 6, impact: 5, inherentScore: 30, residualLikelihood: 1, residualImpact: 1, residualScore: 1 }),
            risk('no-likelihood', { impact: 6, inherentScore: 25, residualImpact: 6, residualScore: 25 }),
            risk('no-impact', { likelihood: 6, inherentScore: 25, residualLikelihood: 6, residualScore: 25 }),
            risk('no-score', { likelihood: 6, impact: 6, residualLikelihood: 6, residualImpact: 6 }),
            risk('default-grid', { tenantId: 'five', likelihood: 5, impact: 5, inherentScore: 25 }),
        ]);
        await expect(findClampedScores(db)).resolves.toEqual([]);
    });

    it('reads past a full page from the last row of it, and each risk once', async () => {
        const many = Array.from({ length: 501 }, (_, i) =>
            risk(`r${String(i).padStart(4, '0')}`, { likelihood: 6, impact: 6, inherentScore: 25 }),
        );
        const c = client(many);
        const found = await findClampedScores(c.db);
        expect(found.map((f) => f.riskId)).toEqual(many.map((r) => r.id));
        expect(c.reads).toHaveLength(2);
        expect(c.reads[0]).not.toHaveProperty('cursor');
        expect(c.reads[1]).toMatchObject({ cursor: { id: 'r0499' }, skip: 1 });
    });

    it('stops at an empty page after a page that was exactly full', async () => {
        const c = client(Array.from({ length: 500 }, (_, i) => risk(`r${String(i).padStart(4, '0')}`)));
        await expect(findClampedScores(c.db)).resolves.toEqual([]);
        expect(c.reads).toHaveLength(2);
    });
});

describe('correcting them', () => {
    it('writes nothing in a dry run, and says what it would change by tenant', async () => {
        const c = client([both]);
        const outcome = await recomputeClampedRiskScores(c.db, { execute: false });
        expect(outcome).toMatchObject({ found: 2, applied: 0, failed: 0 });
        expect([...outcome.byTenant]).toEqual([['six', 2]]);
        expect(outcome.corrections).toHaveLength(2);
        expect(c.transactions()).toBe(0);
    });

    it('writes each score with its ledger event in one transaction, naming no person', async () => {
        const c = client([both]);
        await expect(recomputeClampedRiskScores(c.db, { execute: true })).resolves.toMatchObject({
            found: 2,
            applied: 2,
            failed: 0,
        });
        expect(c.transactions()).toBe(2);
        expect(c.updates).toEqual([
            { where: { id: 'r1' }, data: { inherentScore: 36 } },
            { where: { id: 'r1' }, data: { residualScore: 12 } },
        ]);
        expect(c.events).toEqual([
            {
                data: expect.objectContaining({
                    tenantId: 'six', riskId: 'r1', kind: 'INHERENT', likelihood: 6, impact: 6, score: 36,
                    source: 'MIGRATION', createdByUserId: null, justification: expect.stringContaining('25 -> 36'),
                }),
            },
            { data: expect.objectContaining({ kind: 'RESIDUAL', score: 12, justification: expect.stringContaining('10 -> 12') }) },
        ]);
    });

    it('counts a row it could not write, writes no event for it, and goes on to the rest', async () => {
        const c = client(
            [
                risk('bad', { likelihood: 6, impact: 6, inherentScore: 25 }),
                risk('good', { likelihood: 6, impact: 6, inherentScore: 25 }),
            ],
            ['bad'],
        );
        await expect(recomputeClampedRiskScores(c.db, { execute: true })).resolves.toMatchObject({
            found: 2,
            applied: 1,
            failed: 1,
        });
        expect(c.events).toEqual([{ data: expect.objectContaining({ riskId: 'good' }) }]);
    });
});
