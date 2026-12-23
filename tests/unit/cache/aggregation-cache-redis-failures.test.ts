/**
 * The aggregation cache fails open on every Redis error: a failed version
 * read computes without touching the cache, a failed get computes and still
 * stores, a failed set still returns the computed value; each failure is
 * logged with its message (text for a non-Error). A parameterless aggregation
 * with no dependencies reads no version counter, and the default TTL is 60 s.
 */
const mockRedis = { mget: jest.fn(), get: jest.fn(), set: jest.fn() };
jest.mock('@/lib/redis', () => ({ getRedis: () => mockRedis }));

const mockWarn = jest.fn();
jest.mock('@/lib/observability/logger', () => ({
    logger: { warn: (...a: unknown[]) => mockWarn(...a), debug: jest.fn(), info: jest.fn(), error: jest.fn() },
}));

const mockHit = jest.fn();
const mockMiss = jest.fn();
jest.mock('@/lib/observability/metrics', () => ({
    recordAggregationCacheHit: (...a: unknown[]) => mockHit(...a),
    recordAggregationCacheMiss: (...a: unknown[]) => mockMiss(...a),
}));

import { cachedAggregationRead } from '@/lib/cache/aggregation-cache';
import { SHARED_ROW_SCOPE } from '@/lib/cache/list-cache';

const base = {
    scopeKey: 'tenant-1',
    rowScope: SHARED_ROW_SCOPE,
    aggregation: 'risk-heatmap',
    dependsOn: ['risk'] as const,
    authorize: () => undefined,
};

beforeEach(() => {
    mockRedis.mget.mockReset().mockResolvedValue(['4']);
    mockRedis.get.mockReset().mockResolvedValue(null);
    mockRedis.set.mockReset().mockResolvedValue('OK');
    mockWarn.mockReset();
    mockHit.mockReset();
    mockMiss.mockReset();
});

describe('cachedAggregationRead when Redis fails', () => {
    it.each([
        ['an Error', new Error('READONLY replica'), 'READONLY replica'],
        ['a non-Error', 'connection closed', 'connection closed'],
    ])('computes without caching when the version read throws %s', async (_label, failure, message) => {
        mockRedis.mget.mockRejectedValue(failure);
        const compute = jest.fn(async () => ({ cells: 9 }));
        await expect(cachedAggregationRead({ ...base, compute })).resolves.toEqual({ cells: 9 });
        expect(compute).toHaveBeenCalledTimes(1);
        expect(mockRedis.get).not.toHaveBeenCalled();
        expect(mockRedis.set).not.toHaveBeenCalled();
        expect(mockWarn).toHaveBeenCalledWith('aggregation-cache version-read failed', {
            component: 'aggregation-cache',
            aggregation: 'risk-heatmap',
            error: message,
        });
    });

    it.each([
        ['an Error', new Error('timeout'), 'timeout'],
        ['a non-Error', 42, '42'],
    ])('computes and stores when the get throws %s', async (_label, failure, message) => {
        mockRedis.get.mockRejectedValue(failure);
        await expect(cachedAggregationRead({ ...base, compute: async () => [1, 2] })).resolves.toEqual([1, 2]);
        expect(mockRedis.set).toHaveBeenCalledTimes(1);
        expect(mockMiss).toHaveBeenCalledWith('risk-heatmap', expect.any(Number));
        expect(mockWarn).toHaveBeenCalledWith('aggregation-cache get failed', {
            component: 'aggregation-cache',
            aggregation: 'risk-heatmap',
            error: message,
        });
    });

    it.each([
        ['an Error', new Error('OOM command not allowed'), 'OOM command not allowed'],
        ['a non-Error', 'evicted', 'evicted'],
    ])('returns the computed value when the set throws %s', async (_label, failure, message) => {
        mockRedis.set.mockRejectedValue(failure);
        await expect(cachedAggregationRead({ ...base, compute: async () => 'fresh' })).resolves.toBe('fresh');
        expect(mockWarn).toHaveBeenCalledWith('aggregation-cache set failed', {
            component: 'aggregation-cache',
            aggregation: 'risk-heatmap',
            error: message,
        });
    });
});

describe('cachedAggregationRead keys and expiry', () => {
    it('reads no version counter for an aggregation with no dependencies, and expires after 60 s by default', async () => {
        await cachedAggregationRead({ ...base, dependsOn: [], compute: async () => ({ total: 3 }) });
        expect(mockRedis.mget).not.toHaveBeenCalled();
        expect(mockRedis.set).toHaveBeenCalledTimes(1);
        const [key, value, mode, ttl] = mockRedis.set.mock.calls[0];
        expect(key).toContain('inflect:cache:v2:agg:risk-heatmap:tenant-1:m-:v[]:');
        expect(value).toBe('{"total":3}');
        expect([mode, ttl]).toEqual(['EX', 60]);
    });

    it('keys on the version each dependency read', async () => {
        await cachedAggregationRead({ ...base, ttlSeconds: 15, compute: async () => 0 });
        const [key, , , ttl] = mockRedis.set.mock.calls[0];
        expect(key).toContain(':tenant-1:m-:v[risk=4]:');
        expect(ttl).toBe(15);
    });
});
