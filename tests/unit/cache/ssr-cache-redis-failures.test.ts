/**
 * The SSR payload cache fails open on every Redis error: a failed tenant
 * version read computes without caching, a failed get computes and stores, a
 * failed set still returns the computed payload; each failure is logged with
 * its message (text for a non-Error). The TTL defaults to 60 s.
 */
const mockRedis = { get: jest.fn(), set: jest.fn() };
jest.mock('@/lib/redis', () => ({ getRedis: () => mockRedis }));

const mockWarn = jest.fn();
jest.mock('@/lib/observability/logger', () => ({
    logger: { warn: (...a: unknown[]) => mockWarn(...a), debug: jest.fn(), info: jest.fn(), error: jest.fn() },
}));

const mockMiss = jest.fn();
jest.mock('@/lib/observability/metrics', () => ({
    recordSsrCacheHit: jest.fn(),
    recordSsrCacheMiss: (...a: unknown[]) => mockMiss(...a),
}));

import { tenantVersionKey } from '@/lib/cache/list-cache';
import { cachedSsrPayload } from '@/lib/cache/ssr-cache';

const VERSION_KEY = tenantVersionKey('tenant-1');

const base = { tenantId: 'tenant-1', scope: 'CRM', authorize: () => undefined };

/** A Redis whose version read and payload read answer separately. */
function reads(version: () => Promise<string | null>, payload: () => Promise<string | null>): void {
    mockRedis.get.mockImplementation((key: string) => (key === VERSION_KEY ? version() : payload()));
}

beforeEach(() => {
    mockRedis.get.mockReset();
    mockRedis.set.mockReset().mockResolvedValue('OK');
    mockWarn.mockReset();
    mockMiss.mockReset();
});

describe('cachedSsrPayload when Redis fails', () => {
    it.each([
        ['an Error', new Error('LOADING dataset'), 'LOADING dataset'],
        ['a non-Error', 'socket closed', 'socket closed'],
    ])('computes without caching when the version read throws %s', async (_label, failure, message) => {
        reads(() => Promise.reject(failure), async () => null);
        await expect(cachedSsrPayload({ ...base, route: 'dashboard', compute: async () => ({ a: 1 }) })).resolves.toEqual({ a: 1 });
        expect(mockRedis.get).toHaveBeenCalledTimes(1);
        expect(mockRedis.set).not.toHaveBeenCalled();
        expect(mockWarn).toHaveBeenCalledWith('ssr-cache version-read failed', {
            component: 'ssr-cache',
            route: 'dashboard',
            error: message,
        });
    });

    it.each([
        ['an Error', new Error('timeout'), 'timeout'],
        ['a non-Error', 7, '7'],
    ])('computes and stores, for 60 s by default, when the payload read throws %s', async (_label, failure, message) => {
        reads(async () => '3', () => Promise.reject(failure));
        await expect(cachedSsrPayload({ ...base, route: 'risks', compute: async () => ['r1'] })).resolves.toEqual(['r1']);
        expect(mockRedis.set).toHaveBeenCalledWith('inflect:cache:v2:ssr:risks:tenant-1:mCRM:tv3', '["r1"]', 'EX', 60);
        expect(mockMiss).toHaveBeenCalledWith('risks', expect.any(Number));
        expect(mockWarn).toHaveBeenCalledWith('ssr-cache get failed', {
            component: 'ssr-cache',
            route: 'risks',
            error: message,
        });
    });

    it.each([
        ['an Error', new Error('OOM'), 'OOM'],
        ['a non-Error', 'evicted', 'evicted'],
    ])('returns the payload when the set throws %s', async (_label, failure, message) => {
        reads(async () => null, async () => null);
        mockRedis.set.mockRejectedValue(failure);
        await expect(
            cachedSsrPayload({ ...base, route: 'controls', ttlSeconds: 30, compute: async () => 'html' }),
        ).resolves.toBe('html');
        expect(mockRedis.set.mock.calls[0][0]).toBe('inflect:cache:v2:ssr:controls:tenant-1:mCRM:tv0');
        expect(mockWarn).toHaveBeenCalledWith('ssr-cache set failed', {
            component: 'ssr-cache',
            route: 'controls',
            error: message,
        });
    });
});
