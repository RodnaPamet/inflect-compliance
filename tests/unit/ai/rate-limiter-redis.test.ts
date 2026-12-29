/**
 * GAP-2 — AI rate limiter, Redis-backed path.
 *
 * Proves the limiter uses the shared ioredis singleton (INCR + EXPIRE
 * on write, GET + PTTL on read) when `getRedis()` returns a client,
 * enforces the tenant/user budgets off the Redis counters, and counts in
 * the process when Redis throws.
 */
import { fakeRedis } from '../../helpers/fake-counter-redis';

const redis = fakeRedis();

jest.mock('@/lib/redis', () => ({ getRedis: () => redis }));

import {
    _resetForTesting,
    checkRateLimit,
    recordGeneration,
    takeGeneration,
    getUsageInfo,
    LIMITS,
} from '@/app-layer/ai/risk-assessment/rate-limiter';

beforeEach(() => {
    redis.store.clear();
    redis.ttl.clear();
    redis.throwOn = null;
    _resetForTesting();
});

describe('GAP-2 — Redis-backed AI rate limiter', () => {
    it('records via INCR and sets the window TTL on first write', async () => {
        await recordGeneration('tenant-1', 'user-1');
        // tenant daily counter + user rpm counter both created
        expect(redis.store.get('airl:tenant-daily:tenant-1')).toBe(1);
        expect(redis.store.get('airl:user-rpm:tenant-1:user-1')).toBe(1);
        // 24h + 60s windows
        expect(redis.ttl.get('airl:tenant-daily:tenant-1')).toBe(24 * 60 * 60 * 1000);
        expect(redis.ttl.get('airl:user-rpm:tenant-1:user-1')).toBe(60 * 1000);
    });

    it('re-applies the window when a key was left without a TTL, so a lock-out heals (#5305)', async () => {
        // The EXPIRE after the first INCR failed: the counter exists with no TTL.
        redis.store.set('airl:user-rpm:tenant-1:user-1', LIMITS.USER_PER_MINUTE_LIMIT + 3);
        redis.store.set('airl:tenant-daily:tenant-1', 7);
        await recordGeneration('tenant-1', 'user-1');
        expect(redis.ttl.get('airl:user-rpm:tenant-1:user-1')).toBe(60 * 1000);
        expect(redis.ttl.get('airl:tenant-daily:tenant-1')).toBe(24 * 60 * 60 * 1000);
    });

    it('leaves a running window alone — the control', async () => {
        redis.store.set('airl:user-rpm:tenant-1:user-1', 2);
        redis.ttl.set('airl:user-rpm:tenant-1:user-1', 12_345);
        await recordGeneration('tenant-1', 'user-1');
        expect(redis.ttl.get('airl:user-rpm:tenant-1:user-1')).toBe(12_345);
    });

    it('enforces the tenant daily quota off the Redis counter', async () => {
        redis.store.set('airl:tenant-daily:tenant-1', LIMITS.TENANT_DAILY_QUOTA);
        redis.ttl.set('airl:tenant-daily:tenant-1', 3_600_000);
        await expect(checkRateLimit('tenant-1', 'user-x')).rejects.toThrow(/daily limit/i);
    });

    it('a budget of its own counts under its own name, by its own numbers', async () => {
        const own = { name: 'made-up', daily: 2, perMinute: 9 };
        await recordGeneration('tenant-1', 'user-1', own);
        await recordGeneration('tenant-1', 'user-2', own);
        expect([...redis.store.keys()].sort()).toEqual([
            'airl:made-up:tenant-daily:tenant-1', 'airl:made-up:user-rpm:tenant-1:user-1', 'airl:made-up:user-rpm:tenant-1:user-2',
        ]);
        await expect(checkRateLimit('tenant-1', 'user-3', own)).rejects.toMatchObject({ details: { reason: 'AI_DAILY_LIMIT_REACHED', limit: 2 } });
        await expect(checkRateLimit('tenant-1', 'user-1')).resolves.toBeUndefined();
        expect((await getUsageInfo('tenant-1')).used).toBe(0);
    });

    it('enforces the per-user burst off the Redis counter', async () => {
        redis.store.set('airl:user-rpm:tenant-1:user-1', LIMITS.USER_PER_MINUTE_LIMIT);
        redis.ttl.set('airl:user-rpm:tenant-1:user-1', 30_000);
        await expect(checkRateLimit('tenant-1', 'user-1')).rejects.toThrow(/too many/i);
    });

    it('getUsageInfo reads the tenant counter + derives resetAt from PTTL', async () => {
        redis.store.set('airl:tenant-daily:tenant-1', 7);
        redis.ttl.set('airl:tenant-daily:tenant-1', 5_000);
        const usage = await getUsageInfo('tenant-1');
        expect(usage.used).toBe(7);
        expect(usage.limit).toBe(LIMITS.TENANT_DAILY_QUOTA);
        expect(usage.resetAt).not.toBeNull();
    });

    // Until launch gate H7 a store error let every request through, tested here on
    // purpose, so that an outage would not close the AI features. It opened them
    // without any limit instead, and each request is a paid call. The process counts
    // for itself meanwhile: the features stay open, and so many at a time.
    it('with Redis down it counts in the process: open, and up to the limit', async () => {
        redis.throwOn = 'all';
        for (let i = 0; i < LIMITS.USER_PER_MINUTE_LIMIT; i++) {
            await expect(checkRateLimit('tenant-1', 'user-1')).resolves.toBeUndefined();
            await recordGeneration('tenant-1', 'user-1');
        }
        await expect(checkRateLimit('tenant-1', 'user-1')).rejects.toMatchObject({ details: { reason: 'AI_TOO_MANY_REQUESTS' } });
        await expect(takeGeneration('tenant-1', 'user-1')).rejects.toMatchObject({ details: { reason: 'AI_TOO_MANY_REQUESTS' } });
        expect((await getUsageInfo('tenant-1')).used).toBe(LIMITS.USER_PER_MINUTE_LIMIT);

        // Redis answers again, and its own count holds from there.
        redis.throwOn = null;
        await expect(checkRateLimit('tenant-1', 'user-1')).resolves.toBeUndefined();
    });

    it('a count that an outage left without a window refuses nobody for ever', async () => {
        // Commands that waited for Redis reached it late, and their EXPIRE never came.
        redis.store.set('airl:user-rpm:tenant-1:user-1', LIMITS.USER_PER_MINUTE_LIMIT);
        await expect(checkRateLimit('tenant-1', 'user-1')).resolves.toBeUndefined();
        await expect(takeGeneration('tenant-1', 'user-1')).rejects.toMatchObject({ details: { reason: 'AI_TOO_MANY_REQUESTS' } });
        // Refused once more, and now in a window that ends.
        expect(redis.ttl.get('airl:user-rpm:tenant-1:user-1')).toBe(60 * 1000);
    });
});

describe('a place taken and compared in one step (launch gate H7)', () => {
    const counts = () => [redis.store.get('airl:tenant-daily:tenant-1'), redis.store.get('airl:user-rpm:tenant-1:user-1')];
    const atOnce = (n: number) => Promise.allSettled(Array.from({ length: n }, () => takeGeneration('tenant-1', 'user-1')));

    it('of 20 at once with one place left, one gets it and the others leave nothing behind', async () => {
        for (let i = 1; i < LIMITS.USER_PER_MINUTE_LIMIT; i++) await takeGeneration('tenant-1', 'user-1');
        const settled = await atOnce(20);
        expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
        expect(counts()).toEqual([LIMITS.USER_PER_MINUTE_LIMIT, LIMITS.USER_PER_MINUTE_LIMIT]);
    });

    it('refuses as the check does, with when it resets', async () => {
        redis.store.set('airl:tenant-daily:tenant-1', LIMITS.TENANT_DAILY_QUOTA);
        redis.ttl.set('airl:tenant-daily:tenant-1', 3_600_000);
        const told = (p: Promise<unknown>) => p.then(() => null, (e: { message: string; details: unknown }) => ({ message: e.message, details: e.details }));
        const refusal = await told(takeGeneration('tenant-1', 'user-1'));
        expect(refusal).toMatchObject({ details: { reason: 'AI_DAILY_LIMIT_REACHED', limit: LIMITS.TENANT_DAILY_QUOTA, resetInMinutes: 60 } });
        expect(refusal).toEqual(await told(checkRateLimit('tenant-1', 'user-1')));
        expect(counts()).toEqual([LIMITS.TENANT_DAILY_QUOTA, undefined]);
    });

    it('a place is given back in its own window only', async () => {
        const giveBack = await takeGeneration('tenant-1', 'user-1');
        await giveBack();
        expect(counts()).toEqual([0, 0]);

        const late = await takeGeneration('tenant-1', 'user-1');
        // guardrail-allow: a minute passes on the clock of this process alone.
        const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
        try {
            redis.store.set('airl:user-rpm:tenant-1:user-1', 2); // the next minute's own
            await late();
            expect(counts()).toEqual([0, 2]);
        } finally {
            clock.mockRestore();
        }
    });
});
