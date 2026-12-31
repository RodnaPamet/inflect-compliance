/**
 * Tests for the Redis-backed list-read cache.
 *
 * Mocks ioredis with ioredis-mock so we exercise the real command
 * logic (GET / SET / EX / INCR / EXPIRE) in-process without
 * needing a Redis container.
 *
 * Coverage:
 *   • Cache hit returns the same data as the loader on first call.
 *   • Cache miss runs the loader exactly once, then subsequent
 *     calls hit the cache.
 *   • Different tenants get different cache entries (isolation).
 *   • Different filters get different cache entries.
 *   • Same logical filter, different property order → same entry
 *     (stable hashing).
 *   • `bumpEntityCacheVersion` invalidates — next read misses.
 *   • TTL is respected (entries expire).
 *   • No-Redis fallback: when REDIS_URL is unset, calls the loader
 *     every time and never caches.
 *   • Loader errors propagate without poisoning the cache.
 *   • Tenant isolation: tenant A's cache is never readable by
 *     tenant B even when filters and ops match.
 */

// Force ioredis-mock for the entire test file. Must be before any
// import that transitively loads ioredis (i.e. before getRedis).
jest.mock('ioredis', () => require('ioredis-mock'));

// Provide REDIS_URL so getRedis() doesn't return null in the
// "with cache" tests. Individual no-Redis tests will reset env.
process.env.REDIS_URL = 'redis://localhost:6379';

import {
    cachedListRead,
    cachedDashboardRead,
    bumpEntityCacheVersion,
    stableStringify,
    taskRowScopeKey,
} from '@/lib/cache/list-cache';
import { getRedis, disconnectRedis } from '@/lib/redis';
import type { RequestContext } from '@/app-layer/types';

function fakeCtx(tenantId: string, userId = 'u-test'): RequestContext {
    return {
        tenantId,
        userId,
        role: 'EDITOR',
        permissions: {},
        appPermissions: {},
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any;
}

beforeEach(async () => {
    process.env.REDIS_URL = 'redis://localhost:6379';
    // ioredis-mock shares an in-memory store across client instances.
    // FLUSHALL ensures each test starts with a clean cache; without
    // this, version counters + cache entries leak between tests.
    const redis = getRedis();
    if (redis) {
        await redis.flushall();
    }
});

afterEach(async () => {
    await disconnectRedis();
});

describe('cachedListRead — basic hit/miss', () => {
    it('runs the loader exactly once on miss; second call serves from cache', async () => {
        const ctx = fakeCtx('t-1');
        const loader = jest.fn(async () => [{ id: 'r1', name: 'Risk 1' }]);

        const first = await cachedListRead({
            ctx,
            entity: 'risk',
            operation: 'list',
            params: { status: 'OPEN' },
            loader,
        });
        const second = await cachedListRead({
            ctx,
            entity: 'risk',
            operation: 'list',
            params: { status: 'OPEN' },
            loader,
        });

        expect(first).toEqual(second);
        expect(loader).toHaveBeenCalledTimes(1);
    });

    it('different operations on the same entity are independent cache entries', async () => {
        const ctx = fakeCtx('t-1');
        const loaderList = jest.fn(async () => ['list']);
        const loaderPaginated = jest.fn(async () => ({ items: ['paginated'], pageInfo: {} }));

        await cachedListRead({ ctx, entity: 'risk', operation: 'list', params: {}, loader: loaderList });
        await cachedListRead({ ctx, entity: 'risk', operation: 'listPaginated', params: {}, loader: loaderPaginated });

        // Both loaders fire — different ops are different keys.
        expect(loaderList).toHaveBeenCalledTimes(1);
        expect(loaderPaginated).toHaveBeenCalledTimes(1);
    });
});

describe('cachedListRead — filter sensitivity', () => {
    it('different filter values produce different cache entries', async () => {
        const ctx = fakeCtx('t-1');
        const loader = jest.fn(async (status: string) => [{ status }]);

        await cachedListRead({
            ctx,
            entity: 'risk',
            operation: 'list',
            params: { status: 'OPEN' },
            loader: () => loader('OPEN'),
        });
        await cachedListRead({
            ctx,
            entity: 'risk',
            operation: 'list',
            params: { status: 'CLOSED' },
            loader: () => loader('CLOSED'),
        });

        expect(loader).toHaveBeenCalledTimes(2);
        expect(loader).toHaveBeenNthCalledWith(1, 'OPEN');
        expect(loader).toHaveBeenNthCalledWith(2, 'CLOSED');
    });

    it('same logical filter regardless of property order hits the same entry', async () => {
        const ctx = fakeCtx('t-1');
        const loader = jest.fn(async () => [1]);

        // Property order varies but logical content is identical.
        await cachedListRead({
            ctx,
            entity: 'risk',
            operation: 'list',
            params: { status: 'OPEN', q: 'foo', limit: 50 },
            loader,
        });
        await cachedListRead({
            ctx,
            entity: 'risk',
            operation: 'list',
            params: { limit: 50, status: 'OPEN', q: 'foo' },
            loader,
        });
        await cachedListRead({
            ctx,
            entity: 'risk',
            operation: 'list',
            params: { q: 'foo', limit: 50, status: 'OPEN' },
            loader,
        });

        expect(loader).toHaveBeenCalledTimes(1);
    });
});

describe('cachedListRead — tenant isolation', () => {
    it('two tenants with identical params get independent cache entries', async () => {
        const ctxA = fakeCtx('t-A');
        const ctxB = fakeCtx('t-B');
        const loaderA = jest.fn(async () => [{ tenantId: 't-A' }]);
        const loaderB = jest.fn(async () => [{ tenantId: 't-B' }]);

        const a = await cachedListRead({ ctx: ctxA, entity: 'risk', operation: 'list', params: {}, loader: loaderA });
        const b = await cachedListRead({ ctx: ctxB, entity: 'risk', operation: 'list', params: {}, loader: loaderB });

        // Both loaders fired (tenant A's cache entry can't be read by tenant B).
        expect(loaderA).toHaveBeenCalledTimes(1);
        expect(loaderB).toHaveBeenCalledTimes(1);
        expect(a).toEqual([{ tenantId: 't-A' }]);
        expect(b).toEqual([{ tenantId: 't-B' }]);
    });

    it('a write to tenant A does not invalidate tenant B', async () => {
        const ctxA = fakeCtx('t-A');
        const ctxB = fakeCtx('t-B');
        const loaderB = jest.fn(async () => ['B-data']);

        // Prime tenant B's cache.
        await cachedListRead({ ctx: ctxB, entity: 'risk', operation: 'list', params: {}, loader: loaderB });
        expect(loaderB).toHaveBeenCalledTimes(1);

        // Tenant A invalidates its OWN cache.
        await bumpEntityCacheVersion(ctxA, 'risk');

        // Tenant B's read still hits cache (loader not called again).
        await cachedListRead({ ctx: ctxB, entity: 'risk', operation: 'list', params: {}, loader: loaderB });
        expect(loaderB).toHaveBeenCalledTimes(1);
    });
});

/** A context holding modules, with the CRM read key (P05.1a: holding CRM alone reads none of its tasks). */
function crmReader(ctx: RequestContext, held: string[]): RequestContext {
    return { ...ctx, heldModules: held, appPermissions: { crm: { view: true } } } as unknown as RequestContext;
}

describe('cachedListRead — the held modules (Inflect Business P02.2a)', () => {
    it('a list read while a module was held is never served once it is not', async () => {
        const holding = crmReader(fakeCtx('t-M'), ['CRM']);
        const notHolding = fakeCtx('t-M');
        const withCrm = jest.fn(async () => ['legacy task', 'CRM task']);
        const without = jest.fn(async () => ['legacy task']);

        await cachedListRead({ ctx: holding, entity: 'task', operation: 'list', params: {}, loader: withCrm });
        const after = await cachedListRead({ ctx: notHolding, entity: 'task', operation: 'list', params: {}, loader: without });

        expect(without).toHaveBeenCalledTimes(1);
        expect(after).toEqual(['legacy task']);
    });

    it('the same held set in any order is one entry, and an unknown name is no module', async () => {
        const a = crmReader(fakeCtx('t-M'), ['ERP', 'CRM']);
        const b = crmReader(fakeCtx('t-M'), ['CRM', 'ERP', 'HR']);
        const loader = jest.fn(async () => ['both']);

        await cachedListRead({ ctx: a, entity: 'task', operation: 'list', params: {}, loader });
        await cachedListRead({ ctx: b, entity: 'task', operation: 'list', params: {}, loader });

        expect(loader).toHaveBeenCalledTimes(1);
    });

    it('the dashboard cache keys on them too', async () => {
        // Holding ERP alone reads none of its rows (P25.1a); a desk's view key does.
        const holding = { ...fakeCtx('t-M', 'u-1'), heldModules: ['ERP'], appPermissions: { erp_inventory: { view: true } } } as unknown as RequestContext;
        const notHolding = fakeCtx('t-M', 'u-1');
        const loader1 = jest.fn(async () => ({ openTasks: 3 }));
        const loader2 = jest.fn(async () => ({ openTasks: 2 }));

        await cachedDashboardRead({ ctx: holding, operation: 'executive', loader: loader1 });
        const after = await cachedDashboardRead({ ctx: notHolding, operation: 'executive', loader: loader2 });

        expect(loader2).toHaveBeenCalledTimes(1);
        expect(after).toEqual({ openTasks: 2 });
    });
});

describe('the task row scope (Inflect Business P05.1a)', () => {
    it('a person without the module read key shares the legacy entry: no module task can be in it', async () => {
        const reader = crmReader(fakeCtx('t-M', 'u-1'), ['CRM']);
        const auditor = { ...fakeCtx('t-M', 'u-2'), heldModules: ['CRM'], appPermissions: { crm: { view: false } } } as unknown as RequestContext;
        const legacyOnly = fakeCtx('t-M', 'u-3');

        expect(taskRowScopeKey(auditor)).toBe('-');
        expect(taskRowScopeKey(legacyOnly)).toBe('-');
        expect(taskRowScopeKey(reader)).toBe('CRM:uu-1');
    });

    it('a task list read by one CRM reader is never served to another: a module task can be one person\'s', async () => {
        const first = crmReader(fakeCtx('t-M', 'u-1'), ['CRM']);
        const second = crmReader(fakeCtx('t-M', 'u-2'), ['CRM']);
        const loader1 = jest.fn(async () => ['legacy task', 'private CRM task of u-1']);
        const loader2 = jest.fn(async () => ['legacy task']);

        await cachedListRead({ ctx: first, entity: 'task', operation: 'list', params: {}, loader: loader1 });
        const seen = await cachedListRead({ ctx: second, entity: 'task', operation: 'list', params: {}, loader: loader2 });

        expect(loader2).toHaveBeenCalledTimes(1);
        expect(seen).toEqual(['legacy task']);
    });

    it('a CRM reader\'s task list is never served to somebody without the read key', async () => {
        const reader = crmReader(fakeCtx('t-M', 'u-1'), ['CRM']);
        const auditor = { ...fakeCtx('t-M', 'u-2'), heldModules: ['CRM'], appPermissions: { crm: { view: false } } } as unknown as RequestContext;
        const withCrm = jest.fn(async () => ['legacy task', 'CRM task']);
        const without = jest.fn(async () => ['legacy task']);

        await cachedListRead({ ctx: reader, entity: 'task', operation: 'list', params: {}, loader: withCrm });
        const seen = await cachedListRead({ ctx: auditor, entity: 'task', operation: 'list', params: {}, loader: without });

        expect(without).toHaveBeenCalledTimes(1);
        expect(seen).toEqual(['legacy task']);
    });

    it('an HR reader\'s task list is never served to an API key that carries their user id, nor to them once the key is gone', async () => {
        const hr = { ...fakeCtx('t-M', 'u-1'), heldModules: ['ERP'], appPermissions: { erp_hr: { manage: true } } } as unknown as RequestContext;
        const key = { ...hr, apiKeyId: 'k-1' } as RequestContext;
        const former = { ...hr, appPermissions: { erp_hr: { manage: false } } } as unknown as RequestContext;
        await cachedListRead({ ctx: hr, entity: 'task', operation: 'list', params: {}, loader: async () => ['order task', 'hire step'] });

        for (const ctx of [key, former]) {
            const loader = jest.fn(async () => ['order task']);
            expect(await cachedListRead({ ctx, entity: 'task', operation: 'list', params: {}, loader })).toEqual(['order task']);
        }
        expect(taskRowScopeKey(key)).not.toBe(taskRowScopeKey(hr));
        // Without the key they read no ERP row at all.
        expect(taskRowScopeKey(former)).toBe('-');
    });

    it.each(['control', 'risk'] as const)('a %s list carries counts of tasks, so it is one reader\'s as a task list is', async (entity) => {
        const first = crmReader(fakeCtx('t-M', 'u-1'), ['CRM']);
        const second = crmReader(fakeCtx('t-M', 'u-2'), ['CRM']);
        const loader1 = jest.fn(async () => [{ tasks: 2 }]);
        const loader2 = jest.fn(async () => [{ tasks: 1 }]);

        await cachedListRead({ ctx: first, entity, operation: 'list', params: {}, loader: loader1 });
        const seen = await cachedListRead({ ctx: second, entity, operation: 'list', params: {}, loader: loader2 });

        expect(seen).toEqual([{ tasks: 1 }]);
    });

    it('and stays shared where no module task can be read', async () => {
        const loader = jest.fn(async () => [{ tasks: 1 }]);

        await cachedListRead({ ctx: fakeCtx('t-M', 'u-1'), entity: 'control', operation: 'list', params: {}, loader });
        await cachedListRead({ ctx: fakeCtx('t-M', 'u-2'), entity: 'control', operation: 'list', params: {}, loader });

        expect(loader).toHaveBeenCalledTimes(1);
    });

    it('a list with no task in it stays shared between people', async () => {
        const first = crmReader(fakeCtx('t-M', 'u-1'), ['CRM']);
        const second = crmReader(fakeCtx('t-M', 'u-2'), ['CRM']);
        const loader = jest.fn(async () => ['evidence']);

        await cachedListRead({ ctx: first, entity: 'evidence', operation: 'list', params: {}, loader });
        await cachedListRead({ ctx: second, entity: 'evidence', operation: 'list', params: {}, loader });

        expect(loader).toHaveBeenCalledTimes(1);
    });
});

describe('cachedListRead — invalidation via bumpEntityCacheVersion', () => {
    it('a version bump forces the next read to miss', async () => {
        const ctx = fakeCtx('t-1');
        let counter = 0;
        const loader = jest.fn(async () => {
            counter++;
            return { value: counter };
        });

        const first = await cachedListRead({ ctx, entity: 'risk', operation: 'list', params: {}, loader });
        const second = await cachedListRead({ ctx, entity: 'risk', operation: 'list', params: {}, loader });
        await bumpEntityCacheVersion(ctx, 'risk');
        const third = await cachedListRead({ ctx, entity: 'risk', operation: 'list', params: {}, loader });

        expect(first).toEqual({ value: 1 });
        expect(second).toEqual({ value: 1 }); // cache hit
        expect(third).toEqual({ value: 2 });  // miss after bump
        expect(loader).toHaveBeenCalledTimes(2);
    });

    it('bumping one entity does NOT invalidate another', async () => {
        const ctx = fakeCtx('t-1');
        const loaderRisk = jest.fn(async () => ['risk-data']);
        const loaderControl = jest.fn(async () => ['control-data']);

        // Prime both.
        await cachedListRead({ ctx, entity: 'risk', operation: 'list', params: {}, loader: loaderRisk });
        await cachedListRead({ ctx, entity: 'control', operation: 'list', params: {}, loader: loaderControl });

        await bumpEntityCacheVersion(ctx, 'risk');

        // Risk re-loads (bumped); control still cached.
        await cachedListRead({ ctx, entity: 'risk', operation: 'list', params: {}, loader: loaderRisk });
        await cachedListRead({ ctx, entity: 'control', operation: 'list', params: {}, loader: loaderControl });

        expect(loaderRisk).toHaveBeenCalledTimes(2);
        expect(loaderControl).toHaveBeenCalledTimes(1);
    });
});

describe('cachedListRead — TTL', () => {
    it('expired entries miss; loader runs again', async () => {
        const ctx = fakeCtx('t-1');
        const loader = jest.fn(async () => ['data']);

        await cachedListRead({
            ctx,
            entity: 'risk',
            operation: 'list',
            params: {},
            ttlSeconds: 1,
            loader,
        });

        // Wait for TTL to expire (a hair over 1s).
        await new Promise((r) => setTimeout(r, 1100));

        await cachedListRead({
            ctx,
            entity: 'risk',
            operation: 'list',
            params: {},
            ttlSeconds: 1,
            loader,
        });

        expect(loader).toHaveBeenCalledTimes(2);
    });
});

describe('cachedListRead — no-Redis fallback', () => {
    it('passes through to the loader when REDIS_URL is not configured', async () => {
        await disconnectRedis();
        delete process.env.REDIS_URL;

        const ctx = fakeCtx('t-1');
        const loader = jest.fn(async () => ['fresh']);

        // Two calls — both should call the loader (no caching).
        await cachedListRead({ ctx, entity: 'risk', operation: 'list', params: {}, loader });
        await cachedListRead({ ctx, entity: 'risk', operation: 'list', params: {}, loader });

        expect(loader).toHaveBeenCalledTimes(2);
    });
});

describe('cachedListRead — error propagation', () => {
    it('loader errors propagate (no cached value to serve)', async () => {
        const ctx = fakeCtx('t-1');
        const error = new Error('DB exploded');
        const loader = jest.fn(async () => {
            throw error;
        });

        await expect(
            cachedListRead({ ctx, entity: 'risk', operation: 'list', params: {}, loader }),
        ).rejects.toThrow('DB exploded');
    });

    it('a failed loader does not poison the cache — next call re-runs the loader', async () => {
        const ctx = fakeCtx('t-1');
        let attempt = 0;
        const loader = jest.fn(async () => {
            attempt++;
            if (attempt === 1) throw new Error('transient');
            return ['recovered'];
        });

        await expect(
            cachedListRead({ ctx, entity: 'risk', operation: 'list', params: {}, loader }),
        ).rejects.toThrow('transient');

        const second = await cachedListRead({
            ctx,
            entity: 'risk',
            operation: 'list',
            params: {},
            loader,
        });

        expect(second).toEqual(['recovered']);
        expect(loader).toHaveBeenCalledTimes(2);
    });
});

describe('cachedDashboardRead — short-TTL dashboard cache (PR3)', () => {
    it('runs the loader once on miss; second call serves from cache', async () => {
        const ctx = fakeCtx('t-1', 'u-1');
        const loader = jest.fn(async () => ({ stats: { risks: 7 } }));

        const a = await cachedDashboardRead({ ctx, operation: 'executive', loader });
        const b = await cachedDashboardRead({ ctx, operation: 'executive', loader });

        expect(a).toEqual(b);
        expect(loader).toHaveBeenCalledTimes(1);
    });

    it('keys by USER as well as tenant — defends against per-user payload data', async () => {
        // The dashboard read cache keys by (tenant, user) so a tenant-only
        // key can never leak one user's data to another. Same tenant,
        // different user → independent entries (both loaders fire).
        const ctxU1 = fakeCtx('t-shared', 'u-1');
        const ctxU2 = fakeCtx('t-shared', 'u-2');
        const loader1 = jest.fn(async () => ({ unread: 1 }));
        const loader2 = jest.fn(async () => ({ unread: 2 }));

        const r1 = await cachedDashboardRead({ ctx: ctxU1, operation: 'executive', loader: loader1 });
        const r2 = await cachedDashboardRead({ ctx: ctxU2, operation: 'executive', loader: loader2 });

        expect(loader1).toHaveBeenCalledTimes(1);
        expect(loader2).toHaveBeenCalledTimes(1);
        expect(r1).toEqual({ unread: 1 });
        expect(r2).toEqual({ unread: 2 });
    });

    it('two tenants get independent entries even with the same userId + operation', async () => {
        const ctxA = fakeCtx('t-A', 'u-x');
        const ctxB = fakeCtx('t-B', 'u-x');
        const loaderA = jest.fn(async () => ({ t: 'A' }));
        const loaderB = jest.fn(async () => ({ t: 'B' }));

        await cachedDashboardRead({ ctx: ctxA, operation: 'executive', loader: loaderA });
        await cachedDashboardRead({ ctx: ctxB, operation: 'executive', loader: loaderB });

        expect(loaderA).toHaveBeenCalledTimes(1);
        expect(loaderB).toHaveBeenCalledTimes(1);
    });

    it('passes through to the loader every time when REDIS_URL is unset (dev/test)', async () => {
        await disconnectRedis();
        delete process.env.REDIS_URL;

        const ctx = fakeCtx('t-1', 'u-1');
        const loader = jest.fn(async () => ({ stats: 1 }));

        await cachedDashboardRead({ ctx, operation: 'executive', loader });
        await cachedDashboardRead({ ctx, operation: 'executive', loader });

        expect(loader).toHaveBeenCalledTimes(2);
    });
});

describe('stableStringify — primitive', () => {
    it('produces the same output regardless of property order', () => {
        const a = stableStringify({ z: 1, a: 2, m: { y: 3, x: 4 } });
        const b = stableStringify({ a: 2, m: { x: 4, y: 3 }, z: 1 });
        expect(a).toBe(b);
    });

    it('handles arrays, primitives, and undefined', () => {
        expect(stableStringify(undefined)).toBe('undefined');
        expect(stableStringify(null)).toBe('null');
        expect(stableStringify(42)).toBe('42');
        expect(stableStringify('foo')).toBe('"foo"');
        expect(stableStringify([1, 2, 3])).toBe('[1,2,3]');
        expect(stableStringify({ a: [1, { b: 2 }] })).toBe('{"a":[1,{"b":2}]}');
    });
});
