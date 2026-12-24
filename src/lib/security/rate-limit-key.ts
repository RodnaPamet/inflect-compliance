/**
 * How a caller is counted, and when nobody is.
 *
 * These two live apart from `rate-limit-middleware.ts` because that module
 * imports `next/server`, and an ES module Node runs directly cannot load it:
 * Next.js publishes no `exports` map, so Node looks for a file named exactly
 * `next/server`, finds none and ends the process. The A2A gRPC listener
 * (`dist/a2a-grpc.mjs`) counts its callers and is such a program. Import
 * nothing from `next` here;
 * `tests/guards/node-bundles-resolve-their-imports.test.ts` fails when a
 * program `scripts/build-worker.mjs` builds can reach what Node cannot find.
 *
 * A route handler keeps importing both from `rate-limit-middleware.ts`.
 */

// ─── Key builder ─────────────────────────────────────────────────────

/**
 * Build the canonical rate-limit key.
 *
 *   <scope>:ip:<ip>:u:<userId>   → authenticated
 *   <scope>:ip:<ip>:anon         → unauthenticated
 *
 * Keeping the scope first makes grep/log-filtering easy; keeping the
 * IP before userId means a run of auth failures from a single IP
 * (spraying usernames) clusters under one IP prefix.
 */
export function buildRateLimitKey(
    scope: string,
    ip: string,
    userId?: string | null,
): string {
    const actor = userId ? `u:${userId}` : 'anon';
    return `${scope}:ip:${ip}:${actor}`;
}

// ─── Bypass predicate ────────────────────────────────────────────────

/**
 * True when the current process should skip rate limiting.
 *
 *   - `RATE_LIMIT_ENABLED=0` — explicit operator override for the
 *     whole process.
 *   - `AUTH_TEST_MODE=1` — Playwright / e2e webserver runs with this
 *     set. Next.js dev mode reasserts `NODE_ENV=development` at
 *     startup even when we launched it with `NODE_ENV=test`, so we
 *     can't rely on NODE_ENV alone for the e2e-server bypass.
 *   - `NEXT_TEST_MODE=1` — same shape, belt-and-braces.
 *   - `NODE_ENV=test` AND not explicitly opted-in (`RATE_LIMIT_ENABLED=1`)
 *     — Jest suites hit mutation endpoints in tight loops; a specific
 *     test can opt back in per-process to exercise the limiter itself
 *     (Epic A.2/A.3 suites do this).
 *
 * Read via `process.env` directly (not through `src/env.ts`) so tests
 * can flip the toggle mid-process via env mutation. The validated `env`
 * snapshot is captured at first import and wouldn't pick up per-test
 * flips.
 */
export function isRateLimitBypassed(): boolean {
    if (process.env.RATE_LIMIT_ENABLED === '0') return true;
    if (process.env.AUTH_TEST_MODE === '1') return true;
    if (process.env.NEXT_TEST_MODE === '1') return true;
    if (
        process.env.NODE_ENV === 'test' &&
        process.env.RATE_LIMIT_ENABLED !== '1'
    ) {
        return true;
    }
    return false;
}
