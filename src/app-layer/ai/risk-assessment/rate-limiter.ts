/**
 * AI Risk Assessment — Rate Limiter
 *
 * Shared-store rate limiting for AI generation requests. Limits by
 * tenant (daily quota) and by user (per-minute burst).
 *
 * GAP-2 — moved from a process-local `Map` to the shared ioredis
 * singleton (`@/lib/redis`) so the quota is correct across every
 * replica of a multi-instance deployment. When Redis is not
 * configured (local dev / CI / single-instance self-host) it falls
 * back transparently to an in-process `Map` — same behaviour as
 * before, no config required.
 *
 * With Redis configured but down, it counts in that same in-process
 * `Map` and logs it. An outage must not close the AI features, and it
 * must not open them without a limit either: each call is paid for.
 * Each process then counts for itself until Redis answers again.
 *
 * Two ways to count, by what a caller can wait for:
 *
 *   • `takeGeneration` counts BEFORE the call and refuses in the same
 *     step, so of many callers at once only as many go on as there are
 *     places. The assistant and the modules' questions use it: a call of
 *     theirs takes up to minutes, and every request in them would pass a
 *     check that is counted later.
 *   • `checkRateLimit` reads the counters and `recordGeneration` counts
 *     after a successful generation. Callers at once can all pass the
 *     check before one of them records.
 */
import { type AppError, rateLimited } from '@/lib/errors/types';
import { env } from '@/env';
import { getRedis } from '@/lib/redis';
import { logger } from '@/lib/observability/logger';

// ─── Configuration ───

/** Max AI generation requests per tenant per day */
const TENANT_DAILY_QUOTA = parseInt(env.AI_RISK_DAILY_QUOTA ?? '50', 10);

/** Max AI generation requests per user per minute (burst protection) */
const USER_PER_MINUTE_LIMIT = parseInt(env.AI_RISK_USER_RPM ?? '5', 10);

const ONE_DAY_SECONDS = 24 * 60 * 60;
const ONE_MINUTE_SECONDS = 60;

/**
 * One daily number and one per-minute number. Every AI feature shares
 * `SHARED_BUDGET`. A caller with a budget of its own counts apart from it, under
 * its own name, so neither uses up the other's.
 */
export interface AiBudget {
    /** Part of the counters' keys, so it is never renamed. The shared one has none. */
    readonly name: string | null;
    readonly daily: number;
    readonly perMinute: number;
}

const SHARED_BUDGET: AiBudget = { name: null, daily: TENANT_DAILY_QUOTA, perMinute: USER_PER_MINUTE_LIMIT };

const KEY_PREFIX = 'airl';
const scopeOf = ({ name }: AiBudget) => (name === null ? KEY_PREFIX : `${KEY_PREFIX}:${name}`);
const tenantKey = (tenantId: string, budget = SHARED_BUDGET) => `${scopeOf(budget)}:tenant-daily:${tenantId}`;
const userKey = (tenantId: string, userId: string, budget = SHARED_BUDGET) => `${scopeOf(budget)}:user-rpm:${tenantId}:${userId}`;

// ─── In-Memory Fallback Store ───
//
// Used when `getRedis()` returns null (no REDIS_URL) or Redis fails. Keyed by the
// SAME string keys as the Redis path so both stores share one key shape.

interface RateBucket {
    count: number;
    resetAt: number; // Unix timestamp in ms
}

const memoryBuckets = new Map<string, RateBucket>();

function memoryPeek(key: string): { count: number; ttlMs: number } {
    const now = Date.now();
    const existing = memoryBuckets.get(key);
    if (existing && existing.resetAt > now) {
        return { count: existing.count, ttlMs: existing.resetAt - now };
    }
    return { count: 0, ttlMs: 0 };
}

/** One more in a window: what the window holds with it, how long it still runs, and how to take it out again. */
interface Counted {
    readonly count: number;
    readonly ttlMs: number;
    readonly giveBack: () => Promise<void>;
}

function memoryIncr(key: string, windowSeconds: number): Counted {
    const now = Date.now();
    const existing = memoryBuckets.get(key);
    const bucket = existing && existing.resetAt > now ? existing : { count: 0, resetAt: now + windowSeconds * 1000 };
    bucket.count += 1;
    memoryBuckets.set(key, bucket);
    // From its own window: a later one never counted it.
    return { count: bucket.count, ttlMs: bucket.resetAt - now, giveBack: async () => { bucket.count -= 1; } };
}

// ─── Store abstraction (Redis with memory fallback) ───

/** Read the current count + remaining TTL (ms) for a key. Redis down: this process's own count. */
async function peek(key: string): Promise<{ count: number; ttlMs: number }> {
    const redis = getRedis();
    if (!redis) return memoryPeek(key);
    try {
        const [countStr, pttl] = await Promise.all([redis.get(key), redis.pttl(key)]);
        const count = countStr ? parseInt(countStr, 10) : 0;
        // -1 = no expiry: an increment that Redis got without its EXPIRE, as after
        // an outage. Such a count would refuse for ever, because a refused caller
        // never increments. Read as nothing, so the next increment heals it.
        if (pttl === -1) return { count: 0, ttlMs: 0 };
        // -2 = no key. Clamp non-positive to 0.
        return { count: Number.isNaN(count) ? 0 : count, ttlMs: pttl > 0 ? pttl : 0 };
    } catch (err) {
        logger.error('AI rate-limit peek failed, reading the count of this process', {
            component: 'ai-rate-limit',
            err: err instanceof Error ? err : new Error(String(err)),
        });
        return memoryPeek(key);
    }
}

/** Increment a counter, setting the window TTL on the first write. */
async function incr(key: string, windowSeconds: number): Promise<Counted> {
    const redis = getRedis();
    if (!redis) return memoryIncr(key, windowSeconds);
    try {
        const count = await redis.incr(key);
        let ttlMs = count === 1 ? -1 : await redis.pttl(key);
        if (ttlMs < 0) {
            // First increment starts the rolling window.
            //
            // A key with no TTL never resets (#5305). If the EXPIRE after the
            // first INCR failed (a transient Redis error between the two), the
            // counter kept climbing past the limit and refused that user or
            // tenant every AI call for ever. Re-apply the window whenever a
            // later increment finds none, so the lock-out heals itself.
            await redis.expire(key, windowSeconds);
            ttlMs = windowSeconds * 1000;
        }
        const until = Date.now() + ttlMs;
        return {
            count,
            ttlMs,
            giveBack: async () => {
                // Its window is over, and the next one never counted it.
                if (Date.now() >= until) return;
                await redis.decr(key).catch((err: unknown) => {
                    logger.error('AI rate-limit place not given back, it stays counted', {
                        component: 'ai-rate-limit',
                        err: err instanceof Error ? err : new Error(String(err)),
                    });
                });
            },
        };
    } catch (err) {
        logger.error('AI rate-limit incr failed, counting in this process', {
            component: 'ai-rate-limit',
            err: err instanceof Error ? err : new Error(String(err)),
        });
        return memoryIncr(key, windowSeconds);
    }
}

// ─── Rate Check ───

function dailyLimitReached(budget: AiBudget, ttlMs: number): AppError {
    const resetIn = Math.max(1, Math.ceil(ttlMs / 1000 / 60));
    return rateLimited(
        `AI assessment daily limit reached (${budget.daily}/day). Resets in ~${resetIn} minutes.`,
        { reason: 'AI_DAILY_LIMIT_REACHED', limit: budget.daily, resetInMinutes: resetIn },
    );
}

function tooManyRequests(): AppError {
    return rateLimited(
        `Too many AI assessment requests. Please wait a moment before trying again.`,
        { reason: 'AI_TOO_MANY_REQUESTS' },
    );
}

/**
 * Check rate limits for an AI generation request.
 * Throws `rateLimited` AppError (HTTP 429) if limits are exceeded.
 *
 * Call this BEFORE generating suggestions. It takes no place, so it is also the
 * cheap first look before `takeGeneration`.
 */
export async function checkRateLimit(tenantId: string, userId: string, budget: AiBudget = SHARED_BUDGET): Promise<void> {
    // 1. Tenant daily quota
    const tenant = await peek(tenantKey(tenantId, budget));
    if (tenant.count >= budget.daily) throw dailyLimitReached(budget, tenant.ttlMs);

    // 2. User per-minute burst limit
    const user = await peek(userKey(tenantId, userId, budget));
    if (user.count >= budget.perMinute) throw tooManyRequests();
}

/**
 * Take a place in both limits, or throw what `checkRateLimit` throws.
 *
 * Counting and comparing are one step, so of any number of callers at once only
 * as many go on as there are places. A caller that is refused gives back what it
 * took. Call this right before the model call; `recordGeneration` is then not
 * called, because the place is already counted.
 *
 * @returns gives the place back, for a caller whose failed calls do not count.
 */
export async function takeGeneration(tenantId: string, userId: string, budget: AiBudget = SHARED_BUDGET): Promise<() => Promise<void>> {
    const day = await incr(tenantKey(tenantId, budget), ONE_DAY_SECONDS);
    if (day.count > budget.daily) {
        await day.giveBack();
        throw dailyLimitReached(budget, day.ttlMs);
    }
    const minute = await incr(userKey(tenantId, userId, budget), ONE_MINUTE_SECONDS);
    const giveBack = async () => {
        await minute.giveBack();
        await day.giveBack();
    };
    if (minute.count > budget.perMinute) {
        await giveBack();
        throw tooManyRequests();
    }
    return giveBack;
}

/**
 * Record a successful generation (increment counters).
 * Call this AFTER a successful generation.
 */
export async function recordGeneration(tenantId: string, userId: string, budget: AiBudget = SHARED_BUDGET): Promise<void> {
    await incr(tenantKey(tenantId, budget), ONE_DAY_SECONDS);
    await incr(userKey(tenantId, userId, budget), ONE_MINUTE_SECONDS);
}

/**
 * Get current usage info for a tenant (for UI display).
 */
export async function getUsageInfo(
    tenantId: string,
): Promise<{ used: number; limit: number; resetAt: number | null }> {
    const { count, ttlMs } = await peek(tenantKey(tenantId));
    if (count <= 0) {
        return { used: 0, limit: TENANT_DAILY_QUOTA, resetAt: null };
    }
    return {
        used: count,
        limit: TENANT_DAILY_QUOTA,
        resetAt: ttlMs > 0 ? Date.now() + ttlMs : null,
    };
}

/**
 * Reset rate limits (for testing). Clears only the in-memory fallback
 * store — Redis-backed tests should use unique tenant/user ids per case.
 */
export function _resetForTesting(): void {
    memoryBuckets.clear();
}

// Export constants for test assertions
export const LIMITS = {
    TENANT_DAILY_QUOTA,
    USER_PER_MINUTE_LIMIT,
} as const;
