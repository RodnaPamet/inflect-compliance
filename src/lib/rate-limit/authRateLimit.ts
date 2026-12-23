import { NextRequest, NextResponse } from 'next/server';
import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis';
import { env } from '@/env';
import { edgeLogger } from '@/lib/observability/edge-logger';
import { createWindowCounters, edgeClientIp } from './window-counters';

// Define logical tiers for endpoints
type EndpointTier = 'high' | 'medium' | 'low';

export interface RateLimitResult {
    ok: boolean;
    limit: number;
    remaining: number;
    reset: number;
    retryAfter: number;
}

const WINDOW_MS = 60_000;

/** Requests per minute for one client: an address and the browser it presents. */
const TIER_LIMITS: Readonly<Record<EndpointTier, number>> = { high: 10, medium: 30, low: 60 };

/**
 * The address ceiling, in clients' worth of a tier's budget.
 *
 * The user agent keeps colleagues behind one address from sharing a budget, and
 * it is also text the caller types, so on its own it would open a fresh budget
 * for every value sent. The ceiling is asked first and is keyed by the address
 * alone. Ten is what the MCP address ceiling allows for the same reason
 * (`MCP_IP_CEILING_LIMIT`).
 */
const ADDRESS_CEILING_CLIENTS = 10;

// In-process store: `RATE_LIMIT_MODE=memory`, and the fallback when Upstash is
// not configured.
const _memoryCache = createWindowCounters();

type TierLimiters = Readonly<Record<EndpointTier, Ratelimit>>;

// Lazy initialized Upstash
let _redis: Redis | null = null;
let _limiters: { perClient: TierLimiters; perAddress: TierLimiters } | null = null;
let _initialized = false;

/** For testing: drop every counter and the lazily built Upstash limiters. */
export function _clearAuthRateLimitMemory(): void {
    _memoryCache.clear();
    _redis = null;
    _limiters = null;
    _initialized = false;
}

/** For testing: how many keys the memory store holds. */
export function _authRateLimitKeyCount(): number {
    return _memoryCache.size();
}

function tierLimiters(redis: Redis, clients: number): TierLimiters {
    const build = (tier: EndpointTier) =>
        new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(TIER_LIMITS[tier] * clients, '60 s') });
    return { high: build('high'), medium: build('medium'), low: build('low') };
}

function initUpstash() {
    if (_initialized) return;
    _initialized = true;

    const mode = env.RATE_LIMIT_MODE;
    if (mode !== 'upstash') return;

    try {
        _redis = Redis.fromEnv();
        _limiters = {
            perClient: tierLimiters(_redis, 1),
            perAddress: tierLimiters(_redis, ADDRESS_CEILING_CLIENTS),
        };
    } catch (error) {
        edgeLogger.error('Failed to initialize Upstash Redis', { component: 'rate-limit', err: String(error) });
    }
}

/**
 * Endpoint classification logic.
 * The strictness depends on the risk of the endpoint to abuse.
 */
function classifyEndpoint(pathname: string): EndpointTier {
    if (
        pathname.startsWith('/api/auth/signin') ||
        pathname.startsWith('/api/auth/callback') ||
        pathname.startsWith('/api/auth/signout') ||
        // The SSO entry points are sign-in endpoints too, and they were
        // falling through to the `low` bucket meant for /csrf and
        // /providers — 60/min against credentials sign-in's 10/min. They
        // are unauthenticated, take a tenant slug and a provider id from
        // the query string, and each one does a DB lookup, so the loose
        // tier is exactly what makes slug enumeration cheap.
        pathname.startsWith('/api/auth/sso/')
    ) {
        return 'high';
    }

    if (pathname.startsWith('/api/auth/session')) {
        return 'medium';
    }

    // Default to low for getters like /csrf, /providers, etc.
    return 'low';
}

/** A short digest of the user agent, so its text is never part of a key. */
async function userAgentDigest(req: NextRequest): Promise<string> {
    const ua = req.headers.get('user-agent') || 'unknown';
    try {
        const hashBuffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ua));
        return Array.from(new Uint8Array(hashBuffer))
            .map((b) => b.toString(16).padStart(2, '0'))
            .join('')
            .substring(0, 8);
    } catch {
        // Web Crypto is unavailable: every client of the address shares a bucket.
        return 'unknown';
    }
}

/** Count one request against `key`, in Upstash when it is configured and in memory otherwise. */
async function charge(
    key: string,
    tier: EndpointTier,
    kind: 'perClient' | 'perAddress',
): Promise<RateLimitResult> {
    if (env.RATE_LIMIT_MODE === 'memory' || !_limiters) {
        const clients = kind === 'perAddress' ? ADDRESS_CEILING_CLIENTS : 1;
        return _memoryCache.hit(key, { limit: TIER_LIMITS[tier] * clients, windowMs: WINDOW_MS });
    }
    const result = await _limiters[kind][tier].limit(key);
    return {
        ok: result.success,
        limit: result.limit,
        remaining: result.remaining,
        reset: result.reset, // Unix timestamp in ms
        retryAfter: result.success ? 0 : Math.max(1, Math.ceil((result.reset - Date.now()) / 1000)),
    };
}

/**
 * Main module function.
 * Evaluates rate limit against Upstash Redis (or memory).
 * Can fail-open if Redis throws an exception.
 */
export async function checkAuthRateLimit(req: NextRequest): Promise<{
    ok: boolean;
    response?: NextResponse; // Pre-built 429 response 
    headers?: Headers;       // Headers to append if authorized
}> {
    const enabled = env.RATE_LIMIT_ENABLED !== '0';
    const testMode = env.AUTH_TEST_MODE === '1';
    if (!enabled || testMode) {
        return { ok: true };
    }

    initUpstash();

    try {
        const { pathname } = req.nextUrl;
        const tier = classifyEndpoint(pathname);
        const ip = edgeClientIp(req.headers);

        // The address first: a request over its ceiling opens no client bucket.
        let rlResult = await charge(`rl:auth:${ip}:all:${tier}`, tier, 'perAddress');
        if (rlResult.ok) {
            const client = await userAgentDigest(req);
            rlResult = await charge(`rl:auth:${ip}:${client}:${tier}`, tier, 'perClient');
        }

        const rlHeaders = new Headers({
            'X-RateLimit-Limit': rlResult.limit.toString(),
            'X-RateLimit-Remaining': rlResult.remaining.toString(),
            'X-RateLimit-Reset': rlResult.reset.toString(),
        });

        if (!rlResult.ok) {
            edgeLogger.warn('Rate limit exceeded', { component: 'rate-limit', tier, pathname });
            rlHeaders.set('Retry-After', rlResult.retryAfter.toString());

            // Return appropriate 429 response structure
            return {
                ok: false,
                response: NextResponse.json(
                    { error: 'RATE_LIMITED', retryAfterSeconds: rlResult.retryAfter },
                    { status: 429, headers: rlHeaders }
                )
            };
        }

        return { ok: true, headers: rlHeaders };

    } catch (error) {
        // GLOBAL CIRCUIT BREAKER
        // If everything crashes (e.g. Upstash offline), we fail-open so people can still login to the SaaS.
        edgeLogger.error('Rate limit exception, failing open', { component: 'rate-limit', err: String(error) });
        return { ok: true };
    }
}
