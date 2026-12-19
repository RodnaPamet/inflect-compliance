/**
 * Unit tests — the database half of risk correlations (RQ-8): setting,
 * removing, the matrix the correlations page draws, and the suggestions read
 * from shared assets and controls.
 *
 * The math has its own suite (`risk-correlation.test.ts`). What is held here
 * is the bookkeeping around it: one row per UNORDERED pair, whichever order
 * the caller names the two risks in; a pair naming a risk that is no longer
 * active never lands in the matrix; and links of a risk outside the read never
 * reach a suggestion.
 */
import { makeRequestContext } from '../helpers/make-context';

const db = {
    riskCorrelation: { upsert: jest.fn(), deleteMany: jest.fn(), findMany: jest.fn() },
    risk: { findMany: jest.fn() },
    assetRiskLink: { findMany: jest.fn() },
    riskControl: { findMany: jest.fn() },
};

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: unknown, fn: (d: unknown) => unknown) => fn(db)),
}));

import {
    getCorrelationMatrix,
    removeCorrelation,
    setCorrelation,
    suggestCorrelations,
    validatePSD,
} from '@/app-layer/usecases/risk-correlation';

const editor = makeRequestContext('EDITOR');
const reader = makeRequestContext('READER');

beforeEach(() => {
    jest.clearAllMocks();
    db.riskCorrelation.upsert.mockResolvedValue({ id: 'rc-1' });
    db.riskCorrelation.deleteMany.mockResolvedValue({ count: 1 });
});

describe('setCorrelation', () => {
    it('stores one row per pair, ordered, defaulting to a manual entry with no rationale', async () => {
        await setCorrelation(editor, { riskAId: 'risk-z', riskBId: 'risk-a', coefficient: 0.4 });

        const arg = db.riskCorrelation.upsert.mock.calls[0][0];
        expect(arg.where).toEqual({ tenantId_riskAId_riskBId: { tenantId: 'tenant-1', riskAId: 'risk-a', riskBId: 'risk-z' } });
        expect(arg.create).toMatchObject({ riskAId: 'risk-a', riskBId: 'risk-z', coefficient: 0.4, rationale: null, source: 'MANUAL', createdByUserId: 'user-1' });
        expect(arg.update).toEqual({ coefficient: 0.4, rationale: null, source: 'MANUAL' });
    });

    it('keeps the rationale and source it is given', async () => {
        await setCorrelation(editor, { riskAId: 'risk-a', riskBId: 'risk-b', coefficient: -0.3, rationale: 'Same supplier', source: 'AUTO_SUGGESTED' });

        expect(db.riskCorrelation.upsert.mock.calls[0][0].update).toEqual({ coefficient: -0.3, rationale: 'Same supplier', source: 'AUTO_SUGGESTED' });
    });

    it('refuses a risk correlated with itself', async () => {
        await expect(setCorrelation(editor, { riskAId: 'risk-a', riskBId: 'risk-a', coefficient: 0.5 })).rejects.toThrow(
            'A risk cannot correlate with itself',
        );
        expect(db.riskCorrelation.upsert).not.toHaveBeenCalled();
    });

    it.each([-1.01, 1.01])('refuses a coefficient of %s, outside [-1, 1]', async (coefficient) => {
        await expect(setCorrelation(editor, { riskAId: 'risk-a', riskBId: 'risk-b', coefficient })).rejects.toThrow(
            'Coefficient must be in [-1, 1]',
        );
        expect(db.riskCorrelation.upsert).not.toHaveBeenCalled();
    });

    it('refuses a reader', async () => {
        await expect(setCorrelation(reader, { riskAId: 'risk-a', riskBId: 'risk-b', coefficient: 0.5 })).rejects.toThrow();
        expect(db.riskCorrelation.upsert).not.toHaveBeenCalled();
    });
});

describe('removeCorrelation', () => {
    it('deletes the pair whichever order it is named in', async () => {
        await removeCorrelation(editor, 'risk-z', 'risk-a');

        expect(db.riskCorrelation.deleteMany).toHaveBeenCalledWith({ where: { tenantId: 'tenant-1', riskAId: 'risk-a', riskBId: 'risk-z' } });
    });

    it('refuses a reader', async () => {
        await expect(removeCorrelation(reader, 'risk-a', 'risk-b')).rejects.toThrow();
        expect(db.riskCorrelation.deleteMany).not.toHaveBeenCalled();
    });
});

describe('getCorrelationMatrix', () => {
    it('is empty, and reads as valid, for a tenant with no risks', async () => {
        db.risk.findMany.mockResolvedValue([]);
        db.riskCorrelation.findMany.mockResolvedValue([]);

        await expect(getCorrelationMatrix(reader)).resolves.toMatchObject({
            riskIds: [],
            matrix: [],
            isPositiveSemiDefinite: true,
            minEigenvalue: 0,
        });
    });

    it('fills both halves of the matrix, and leaves out a pair naming an inactive risk', async () => {
        db.risk.findMany.mockResolvedValue([
            { id: 'risk-a', title: 'A' },
            { id: 'risk-b', title: 'B' },
        ]);
        db.riskCorrelation.findMany.mockResolvedValue([
            { riskAId: 'risk-a', riskBId: 'risk-b', coefficient: 0.5 },
            { riskAId: 'risk-a', riskBId: 'risk-gone', coefficient: 0.9 },
        ]);

        const m = await getCorrelationMatrix(reader);

        expect(m.riskTitles).toEqual(['A', 'B']);
        expect(m.matrix).toEqual([
            [1, 0.5],
            [0.5, 1],
        ]);
        expect(m.isPositiveSemiDefinite).toBe(true);
        expect(m.isPositiveDefinite).toBe(true);
    });
});

describe('suggestCorrelations', () => {
    it('suggests nothing with fewer than two risks, and reads no links', async () => {
        db.risk.findMany.mockResolvedValue([{ id: 'risk-a' }]);

        await expect(suggestCorrelations(reader)).resolves.toEqual([]);
        expect(db.assetRiskLink.findMany).not.toHaveBeenCalled();
        expect(db.riskControl.findMany).not.toHaveBeenCalled();
    });

    it('suggests a pair from a shared asset and a shared control, ignoring links of risks outside the read', async () => {
        db.risk.findMany.mockResolvedValue([{ id: 'risk-a' }, { id: 'risk-b' }, { id: 'risk-c' }]);
        db.assetRiskLink.findMany.mockResolvedValue([
            { riskId: 'risk-a', assetId: 'asset-1' },
            { riskId: 'risk-b', assetId: 'asset-1' },
            { riskId: 'risk-outside', assetId: 'asset-1' },
        ]);
        db.riskControl.findMany.mockResolvedValue([
            { riskId: 'risk-b', controlId: 'ctl-1' },
            { riskId: 'risk-c', controlId: 'ctl-1' },
            { riskId: 'risk-outside', controlId: 'ctl-1' },
        ]);

        const suggestions = await suggestCorrelations(reader);

        expect(suggestions).toEqual([
            { riskAId: 'risk-a', riskBId: 'risk-b', suggestedCoefficient: 0.4, reason: 'share 1 asset(s)' },
            { riskAId: 'risk-b', riskBId: 'risk-c', suggestedCoefficient: 0.3, reason: 'share 1 control(s)' },
        ]);
        expect(db.assetRiskLink.findMany.mock.calls[0][0].where).toEqual({ tenantId: 'tenant-1', riskId: { in: ['risk-a', 'risk-b', 'risk-c'] } });
    });
});

describe('validatePSD', () => {
    it('reads an empty matrix as valid', () => {
        expect(validatePSD([])).toEqual({ valid: true, minEigenvalue: 0 });
    });
});
