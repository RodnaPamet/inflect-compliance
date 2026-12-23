/**
 * Edge-runtime read-rate-limit for tenant-scoped GET API routes.
 *
 * GAP-17. The preset (`API_READ_LIMIT`) lives in
 * `src/lib/security/rate-limit.ts` so all rate-limit budgets share
 * one source of truth. This module is the Edge-runtime *enforcement*
 * surface: it mirrors `authRateLimit.ts` (same Upstash + in-memory
 * fallback shape, same fail-open posture) and is invoked from
 * `src/middleware.ts` before tenant-scoped GETs reach a route
 * handler.
 *
 * Why a separate module from authRateLimit:
 *   - Different bucket key (tenant-scoped vs auth-flow-scoped).
 *   - Different exclusion logic (health/docs paths).
 *   - Different limits (120/min vs 10/30/60 by auth tier).
 *   Sharing one file would force a switch on `pathname` that smears
 *   two unrelated policies together.
 *
 * Why no preset re-export here: the limit values are a runtime
 * construction concern and live in `src/lib/security/rate-limit.ts`
 * with the rest of the presets (`API_MUTATION_LIMIT`,
 * `LOGIN_LIMIT`, …). Importing the constant here keeps the numbers
 * in one place; if a future PR tunes the limit, it lands in the
 * presets file and this module picks it up automatically.
 */
import { NextRequest, NextResponse } from 'next/server';
import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis';
import { env } from '@/env';
import { API_READ_LIMIT } from '@/lib/security/rate-limit';
import { edgeLogger } from '@/lib/observability/edge-logger';
import { createWindowCounters, edgeClientIp, type WindowVerdict } from './window-counters';

// ─── Exclusions ─────────────────────────────────────────────────────
//
// Paths that the read-tier MUST NOT throttle even when matched by
// the GET-on-/api shape. Keep this list narrow and exact-match-prefix
// — overbroad exclusions would create gaps in the rate-limit shield.

const EXCLUDED_PATHS: readonly string[] = [
    // Health/probe endpoints — operators need these to work even
    // when an attacker is hammering the API.
    '/api/health',
    '/api/livez',
    '/api/readyz',
    // Future API documentation surface (per GAP-17 spec). Not a
    // current route, but listing here means adding it later doesn't
    // require touching this module.
    '/api/docs',
];

/**
 * Match logic for the read tier. Exposed for tests + reuse — the
 * middleware calls this to decide whether to invoke the rate-limit
 * check at all.
 *
 * Subject to throttle:
 *   - GET requests on /api/t/<slug>/...
 *
 * Not subject:
 *   - Non-GET methods (mutations have their own tier via withApiErrorHandling)
 *   - Anything not under /api/t/
 *   - Anything in EXCLUDED_PATHS (health probes, /api/docs)
 *
 * The exclusion check uses prefix-match against `path` or `path + '/'`
 * so `/api/health` matches but `/api/healthcheck` does not.
 */
export function isApiReadRateLimited(method: string, pathname: string): boolean {
    if (method !== 'GET') return false;
    if (!pathname.startsWith('/api/t/')) return false;
    for (const excluded of EXCLUDED_PATHS) {
        if (pathname === excluded || pathname.startsWith(excluded + '/')) {
            return false;
        }
    }
    return true;
}

/**
 * Extract the tenant slug from a `/api/t/<slug>/...` path.
 * Returns null when the shape doesn't match (caller should never
 * call this for non-tenant paths; we return null defensively rather
 * than throwing so the middleware path stays simple).
 */
export function extractTenantSlug(pathname: string): string | null {
    const m = pathname.match(/^\/api\/t\/([^/]+)/);
    return m ? m[1] : null;
}

// ─── Upstash + memory-fallback infrastructure ──────────────────────
//
// Mirrors authRateLimit.ts: Upstash for production multi-replica
// correctness, in-memory Map for local dev / test. Same fail-open
// posture — Upstash outage doesn't take down the API.

const _memoryCache = createWindowCounters();

let _limiter: Ratelimit | null = null;
let _initialized = false;

function init() {
    if (_initialized) return;
    _initialized = true;
    if (env.RATE_LIMIT_MODE !== 'upstash') return;
    try {
        const redis = Redis.fromEnv();
        _limiter = new Ratelimit({
            redis,
            limiter: Ratelimit.slidingWindow(
                API_READ_LIMIT.maxAttempts,
                `${API_READ_LIMIT.windowMs} ms`,
            ),
            prefix: 'rl:api-read',
        });
    } catch (err) {
        edgeLogger.error('Failed to initialize Upstash for API read rate limit', {
            component: 'rate-limit',
            err: String(err),
        });
    }
}

/**
 * Build the read-tier key.
 *
 *   rl:api-read:t:<tenantSlug>:ip:<ip>:u:<userId|anon>
 *
 * Tenant-slug is part of the key namespace so a user with the same
 * IP across two tenants gets two independent budgets. Per-tenant
 * scoping is the spec; per-user-per-tenant is more precise without
 * making one user starve coworkers.
 */
function buildKey(tenantSlug: string | null, ip: string, userId: string | null): string {
    return `rl:api-read:t:${tenantSlug ?? 'unknown'}:ip:${ip}:u:${userId ?? 'anon'}`;
}

function checkMemory(key: string): WindowVerdict {
    return _memoryCache.hit(key, {
        limit: API_READ_LIMIT.maxAttempts,
        windowMs: API_READ_LIMIT.windowMs,
    });
}

// Test-only — clears the memory store. Exported via a defined name
// rather than re-exposing _memoryCache so the production callsites
// can't reach it accidentally.
export function _clearApiReadRateLimitMemory(): void {
    _memoryCache.clear();
    _initialized = false;
    _limiter = null;
}

/** Test-only — how many keys the memory store holds. */
export function _apiReadRateLimitKeyCount(): number {
    return _memoryCache.size();
}

/**
 * Bypass predicate. Mirror of `authRateLimit.ts`'s gates so the
 * read tier honours the same operator + test escape hatches and
 * doesn't surprise contributors who already know the convention.
 */
function isBypassed(): boolean {
    if (env.RATE_LIMIT_ENABLED === '0') return true;
    if (env.AUTH_TEST_MODE === '1') return true;
    if (process.env.NEXT_TEST_MODE === '1') return true;
    return false;
}

export interface ApiReadRateLimitResult {
    ok: boolean;
    /** Pre-built 429 response when blocked; absent when allowed. */
    response?: NextResponse;
}

/**
 * Enforce the read-tier rate limit. Called from middleware after
 * the JWT is verified and the tenant-access gate has passed, and by each
 * anonymous edge surface under a scope of its own.
 *
 * `tenantSlug` is part of the key AND is logged on a refusal. Before anybody
 * is authenticated, pass a fixed scope: text the caller chose (a slug, an id, a
 * bearer value) would open a fresh budget for every value they send.
 *
 * Fail-open: if Upstash throws, we let the request through and log
 * it. Same posture as authRateLimit — a Redis outage shouldn't
 * brown out the API.
 */
export async function checkApiReadRateLimit(
    req: NextRequest,
    userId: string | null,
    tenantSlug: string | null,
): Promise<ApiReadRateLimitResult> {
    if (isBypassed()) return { ok: true };

    init();
    const ip = edgeClientIp(req.headers);
    const key = buildKey(tenantSlug, ip, userId);

    let check: WindowVerdict;
    try {
        if (env.RATE_LIMIT_MODE !== 'upstash' || !_limiter) {
            check = checkMemory(key);
        } else {
            const r = await _limiter.limit(key);
            check = {
                ok: r.success,
                limit: r.limit,
                remaining: r.remaining,
                reset: r.reset,
                retryAfter: r.success
                    ? 0
                    : Math.max(1, Math.ceil((r.reset - Date.now()) / 1000)),
            };
        }
    } catch (err) {
        edgeLogger.error('API read rate limit exception, failing open', {
            component: 'rate-limit',
            err: String(err),
        });
        return { ok: true };
    }

    if (!check.ok) {
        edgeLogger.warn('API read rate limit exceeded', {
            component: 'rate-limit',
            scope: 'api-read',
            tenantSlug: tenantSlug ?? '(unknown)',
            // Don't log the IP at warn level — it's PII. The
            // request-id stamped by middleware on every response
            // ties this back to the offending caller in logs.
        });
        return {
            ok: false,
            response: NextResponse.json(
                {
                    error: {
                        code: 'RATE_LIMITED',
                        scope: 'api-read',
                        message: `Too many read requests. Retry after ${check.retryAfter} seconds.`,
                        retryAfterSeconds: check.retryAfter,
                    },
                },
                {
                    status: 429,
                    headers: {
                        'Retry-After': String(check.retryAfter),
                        'X-RateLimit-Limit': String(check.limit),
                        'X-RateLimit-Remaining': '0',
                        'X-RateLimit-Reset': String(check.reset),
                    },
                },
            ),
        };
    }

    return { ok: true };
}
