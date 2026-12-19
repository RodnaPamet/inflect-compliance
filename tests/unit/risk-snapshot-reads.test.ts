/**
 * Unit tests — the two reads over the daily risk snapshots
 * (`getRiskHistory`, `getPortfolioTrend`, RQ-9).
 *
 * Both take an optional window. What matters is that an open end stays open:
 * a `since` alone must not invent an upper bound, and no window must not add
 * a `snapshotAt` term at all (an empty `{}` there would still be a filter).
 */
import { makeRequestContext } from '../helpers/make-context';

const mockRiskSnapshotFindMany = jest.fn();
const mockPortfolioSnapshotFindMany = jest.fn();

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: unknown, fn: (db: unknown) => unknown) =>
        fn({
            riskSnapshot: { findMany: (...a: unknown[]) => mockRiskSnapshotFindMany(...a) },
            portfolioSnapshot: { findMany: (...a: unknown[]) => mockPortfolioSnapshotFindMany(...a) },
        }),
    ),
}));

import {
    cleanupSnapshots,
    getPortfolioTrend,
    getRiskHistory,
    takeSnapshot,
} from '@/app-layer/usecases/risk-snapshot';

const since = new Date('2026-06-01T00:00:00.000Z');
const until = new Date('2026-12-01T00:00:00.000Z');

beforeEach(() => {
    jest.clearAllMocks();
    mockRiskSnapshotFindMany.mockResolvedValue([{ id: 'rs-1' }]);
    mockPortfolioSnapshotFindMany.mockResolvedValue([{ id: 'ps-1' }]);
});

describe('getRiskHistory', () => {
    const ctx = makeRequestContext('READER');

    it('reads one risk’s whole history, oldest first, when no window is given', async () => {
        await expect(getRiskHistory(ctx, 'risk-1')).resolves.toEqual([{ id: 'rs-1' }]);

        expect(mockRiskSnapshotFindMany).toHaveBeenCalledWith({
            where: { tenantId: 'tenant-1', riskId: 'risk-1' },
            orderBy: { snapshotAt: 'asc' },
            take: 1000,
        });
    });

    it.each([
        ['a start only', { since }, { gte: since }],
        ['an end only', { until }, { lte: until }],
        ['both ends', { since, until }, { gte: since, lte: until }],
    ])('bounds the history by %s', async (_label, opts, snapshotAt) => {
        await getRiskHistory(ctx, 'risk-1', opts);

        expect(mockRiskSnapshotFindMany.mock.calls[0][0].where).toEqual({
            tenantId: 'tenant-1',
            riskId: 'risk-1',
            snapshotAt,
        });
    });

    it('refuses a context without the read tier', async () => {
        // A confined role (a client of an audit firm) holds no read tier.
        await expect(getRiskHistory(makeRequestContext('CLIENT'), 'risk-1')).rejects.toThrow();
        expect(mockRiskSnapshotFindMany).not.toHaveBeenCalled();
    });
});

describe('getPortfolioTrend', () => {
    const ctx = makeRequestContext('READER');

    it('reads every portfolio snapshot, oldest first, when no window is given', async () => {
        await expect(getPortfolioTrend(ctx)).resolves.toEqual([{ id: 'ps-1' }]);

        expect(mockPortfolioSnapshotFindMany).toHaveBeenCalledWith({
            where: { tenantId: 'tenant-1' },
            orderBy: { snapshotAt: 'asc' },
            take: 1000,
        });
    });

    it.each([
        ['a start only', { since }, { gte: since }],
        ['an end only', { until }, { lte: until }],
        ['both ends', { since, until }, { gte: since, lte: until }],
    ])('bounds the trend by %s', async (_label, opts, snapshotAt) => {
        await getPortfolioTrend(ctx, opts);

        expect(mockPortfolioSnapshotFindMany.mock.calls[0][0].where).toEqual({ tenantId: 'tenant-1', snapshotAt });
    });
});

describe('takeSnapshot / cleanupSnapshots — the empty and the default cases', () => {
    // These take the job's own client, not a tenant context.
    it('a tenant with no risks records a portfolio row of zeros, and no risk rows', async () => {
        const db = {
            portfolioSnapshot: {
                findFirst: jest.fn().mockResolvedValue(null),
                create: jest.fn().mockResolvedValue({}),
            },
            risk: { findMany: jest.fn().mockResolvedValue([]) },
            riskSnapshot: { createMany: jest.fn() },
        };

        const out = await takeSnapshot(db as never, 'tenant-1', new Date('2026-12-19T15:30:00.000Z'));

        expect(out).toEqual({ riskSnapshots: 0, portfolioSnapshot: true });
        expect(db.riskSnapshot.createMany).not.toHaveBeenCalled();
        expect(db.portfolioSnapshot.create.mock.calls[0][0].data).toMatchObject({
            totalRiskCount: 0,
            openRiskCount: 0,
            quantifiedCount: 0,
            totalAle: null,
            avgAle: null,
            maxSingleAle: null,
            totalScore: 0,
            avgScore: 0,
            snapshotAt: new Date('2026-12-19T00:00:00.000Z'),
        });
    });

    it('keeps two years of snapshots unless told otherwise', async () => {
        const db = {
            riskSnapshot: { deleteMany: jest.fn().mockResolvedValue({ count: 2 }) },
            portfolioSnapshot: { deleteMany: jest.fn().mockResolvedValue({ count: 1 }) },
        };
        const now = new Date('2026-12-19T00:00:00.000Z');

        await expect(cleanupSnapshots(db as never, 'tenant-1', undefined, now)).resolves.toBe(3);

        const cutoff = new Date(now.getTime() - 730 * 86400000);
        expect(db.riskSnapshot.deleteMany).toHaveBeenCalledWith({ where: { tenantId: 'tenant-1', snapshotAt: { lt: cutoff } } });
        expect(db.portfolioSnapshot.deleteMany).toHaveBeenCalledWith({ where: { tenantId: 'tenant-1', snapshotAt: { lt: cutoff } } });
    });
});
