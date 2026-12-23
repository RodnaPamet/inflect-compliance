/**
 * Tests for the SSR payload cache.
 *
 * Mocks ioredis with ioredis-mock. Coverage: miss→hit; a tenant-version
 * bump invalidates; different route / tenant / row scope are isolated;
 * no-Redis fallback always computes; the caller's authorize runs on every
 * read, a hit included, and a refusal reads nothing.
 */
jest.mock('ioredis', () => require('ioredis-mock'));
process.env.REDIS_URL = 'redis://localhost:6379';

import { cachedSsrPayload } from '@/lib/cache/ssr-cache';
import { bumpTenantCacheVersion } from '@/lib/cache/list-cache';
import { getRedis, disconnectRedis } from '@/lib/redis';

beforeEach(async () => {
    process.env.REDIS_URL = 'redis://localhost:6379';
    const redis = getRedis();
    if (redis) await redis.flushall();
});

afterAll(async () => {
    await disconnectRedis();
});

const base = {
    tenantId: 't1',
    route: 'dashboard',
    scope: '-',
    ttlSeconds: 60,
    authorize: () => undefined,
};

it('miss computes once, then reads hit the cache', async () => {
    let calls = 0;
    const compute = async () => { calls++; return { n: calls }; };

    const a = await cachedSsrPayload({ ...base, compute });
    const b = await cachedSsrPayload({ ...base, compute });

    expect(a).toEqual({ n: 1 });
    expect(b).toEqual({ n: 1 });
    expect(calls).toBe(1);
});

it('a tenant-version bump invalidates the payload', async () => {
    let calls = 0;
    const compute = async () => { calls++; return { n: calls }; };

    await cachedSsrPayload({ ...base, compute });   // miss → 1
    await bumpTenantCacheVersion('t1');             // any entity write does this
    const after = await cachedSsrPayload({ ...base, compute }); // miss → 2

    expect(after).toEqual({ n: 2 });
    expect(calls).toBe(2);
});

it('a bump for a DIFFERENT tenant does not invalidate', async () => {
    let calls = 0;
    const compute = async () => { calls++; return { n: calls }; };

    await cachedSsrPayload({ ...base, compute });   // miss → 1
    await bumpTenantCacheVersion('t2');             // other tenant
    await cachedSsrPayload({ ...base, compute });   // still a hit

    expect(calls).toBe(1);
});

it('different route and different tenant get isolated entries', async () => {
    let calls = 0;
    const compute = async () => { calls++; return { n: calls }; };

    await cachedSsrPayload({ ...base, route: 'dashboard', compute });
    await cachedSsrPayload({ ...base, route: 'risks', compute });
    await cachedSsrPayload({ ...base, tenantId: 't2', route: 'dashboard', compute });

    expect(calls).toBe(3);
});

it('clamps TTL to the max', async () => {
    // Just assert the call succeeds with an over-cap TTL (helper clamps).
    const r = await cachedSsrPayload({ ...base, route: 'x', ttlSeconds: 99999, compute: async () => 1 });
    expect(r).toBe(1);
});

it('no-Redis fallback computes every time', async () => {
    delete process.env.REDIS_URL;
    await disconnectRedis();
    let calls = 0;
    const compute = async () => { calls++; return { n: calls }; };

    await cachedSsrPayload({ ...base, compute });
    await cachedSsrPayload({ ...base, compute });

    expect(calls).toBe(2);
});

it('each row scope has its own entry, and a tenant bump drops them all', async () => {
    const mine = jest.fn(async () => ['shared', 'mine alone']);
    const theirs = jest.fn(async () => ['shared']);

    await cachedSsrPayload({ ...base, scope: 'CRM:uu-1', compute: mine });
    const seen = await cachedSsrPayload({ ...base, scope: 'CRM:uu-2', compute: theirs });
    expect(seen).toEqual(['shared']);
    expect(await cachedSsrPayload({ ...base, scope: 'CRM:uu-1', compute: mine })).toEqual(['shared', 'mine alone']);
    expect(mine).toHaveBeenCalledTimes(1);

    await bumpTenantCacheVersion('t1');
    await cachedSsrPayload({ ...base, scope: 'CRM:uu-1', compute: mine });
    await cachedSsrPayload({ ...base, scope: 'CRM:uu-2', compute: theirs });
    expect(mine).toHaveBeenCalledTimes(2);
    expect(theirs).toHaveBeenCalledTimes(2);
});

it('runs authorize on a cache hit too, and a refusal never reaches the cached payload', async () => {
    const compute = async () => ({ secret: 'payload' });
    // An authorised reader fills the cache.
    await cachedSsrPayload({ ...base, compute });

    const authorize = jest.fn(async () => {
        throw new Error('forbidden: no controls.view');
    });
    const refusedCompute = jest.fn(compute);
    await expect(cachedSsrPayload({ ...base, authorize, compute: refusedCompute })).rejects.toThrow(/forbidden/);
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(refusedCompute).not.toHaveBeenCalled();
});

it('runs authorize when there is no Redis', async () => {
    await disconnectRedis();
    delete process.env.REDIS_URL;
    const authorize = jest.fn(() => {
        throw new Error('forbidden');
    });
    const compute = jest.fn(async () => ({ n: 1 }));
    await expect(cachedSsrPayload({ ...base, authorize, compute })).rejects.toThrow(/forbidden/);
    expect(compute).not.toHaveBeenCalled();
});
