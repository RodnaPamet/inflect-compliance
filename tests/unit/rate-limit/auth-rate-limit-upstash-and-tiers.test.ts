/**
 * The edge auth rate limit in Upstash mode: the address ceiling is asked first
 * and then the client's own tier limiter, a refusal carries the seconds until
 * its reset, a limiter that cannot be built falls back to the in-memory window,
 * and a limiter that throws fails open. Also: the session probe is the medium
 * tier, and the client key is the first forwarded address (or 127.0.0.1 when
 * none is forwarded).
 */
const mockEnv: Record<string, string | undefined> = {};
jest.mock('@/env', () => ({ env: mockEnv }));

const mockLog = { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() };
jest.mock('@/lib/observability/edge-logger', () => ({ edgeLogger: mockLog }));

const mockFromEnv = jest.fn();
jest.mock('@upstash/redis', () => ({ Redis: { fromEnv: () => mockFromEnv() } }));

const mockLimit = jest.fn();
const mockWindows: Array<[number, string]> = [];
jest.mock('@upstash/ratelimit', () => {
    class MockRatelimit {
        static slidingWindow(n: number, w: string): { n: number; w: string } {
            mockWindows.push([n, w]);
            return { n, w };
        }

        private readonly window: { n: number; w: string };

        constructor(opts: { limiter: { n: number; w: string } }) {
            this.window = opts.limiter;
        }

        limit(key: string): Promise<unknown> {
            return mockLimit(key, this.window.n);
        }
    }
    return { Ratelimit: MockRatelimit };
});

import { NextRequest } from 'next/server';

type Check = typeof import('@/lib/rate-limit/authRateLimit').checkAuthRateLimit;

/** A fresh module, so the lazy Upstash initialisation runs again under this test's env. */
async function freshCheck(): Promise<Check> {
    let check: Check | undefined;
    await jest.isolateModulesAsync(async () => {
        check = (await import('@/lib/rate-limit/authRateLimit')).checkAuthRateLimit;
    });
    if (!check) throw new Error('module did not load');
    return check;
}

function request(path: string, headers: Record<string, string> = {}): NextRequest {
    const req = new NextRequest(`http://localhost${path}`);
    for (const [k, v] of Object.entries(headers)) req.headers.set(k, v);
    return req;
}

beforeEach(() => {
    for (const k of Object.keys(mockEnv)) delete mockEnv[k];
    mockEnv.RATE_LIMIT_ENABLED = '1';
    mockEnv.AUTH_TEST_MODE = '0';
    mockFromEnv.mockReset().mockReturnValue({ kind: 'redis' });
    mockLimit.mockReset();
    mockWindows.length = 0;
    Object.values(mockLog).forEach((fn) => fn.mockReset());
});

afterEach(() => {
    jest.useRealTimers();
});

describe('checkAuthRateLimit in Upstash mode', () => {
    it('lets a request through with the limiter headers when the tier allows it', async () => {
        mockEnv.RATE_LIMIT_MODE = 'upstash';
        mockLimit.mockResolvedValue({ success: true, limit: 10, remaining: 9, reset: 1_700_000_060_000 });
        const check = await freshCheck();
        const result = await check(request('/api/auth/signin', { 'x-forwarded-for': '10.0.0.5' }));
        expect(result.ok).toBe(true);
        expect(result.headers?.get('X-RateLimit-Limit')).toBe('10');
        expect(result.headers?.get('X-RateLimit-Remaining')).toBe('9');
        expect(result.headers?.get('X-RateLimit-Reset')).toBe('1700000060000');
        // One limiter per tier for a client, and one per tier for a whole address.
        expect(mockWindows).toEqual([
            [10, '60 s'], [30, '60 s'], [60, '60 s'],
            [100, '60 s'], [300, '60 s'], [600, '60 s'],
        ]);
        // The high tier answered twice: the address ceiling, then the client.
        expect(mockLimit).toHaveBeenCalledTimes(2);
        expect(mockLimit.mock.calls[0]).toEqual(['rl:auth:10.0.0.5:all:high', 100]);
        const [key, windowLimit] = mockLimit.mock.calls[1];
        expect(windowLimit).toBe(10);
        expect(key).toMatch(/^rl:auth:10\.0\.0\.5:/);
        expect(key).toMatch(/:high$/);
    });

    it('refuses with 429 and the seconds until the window resets', async () => {
        mockEnv.RATE_LIMIT_MODE = 'upstash';
        jest.useFakeTimers({ now: 1_700_000_000_000 });
        mockLimit
            .mockResolvedValueOnce({ success: true, limit: 300, remaining: 299, reset: 1_700_000_060_000 })
            .mockResolvedValueOnce({ success: false, limit: 30, remaining: 0, reset: 1_700_000_012_500 });
        const check = await freshCheck();
        const result = await check(request('/api/auth/session'));
        expect(result.ok).toBe(false);
        expect(result.response?.status).toBe(429);
        expect(result.response?.headers.get('Retry-After')).toBe('13');
        await expect(result.response?.json()).resolves.toEqual({ error: 'RATE_LIMITED', retryAfterSeconds: 13 });
        expect(mockLimit.mock.calls.map((call) => call[1])).toEqual([300, 30]);
        expect(mockLog.warn).toHaveBeenCalledWith('Rate limit exceeded', {
            component: 'rate-limit',
            tier: 'medium',
            pathname: '/api/auth/session',
        });
    });

    it('opens no client bucket once the address is over its ceiling', async () => {
        mockEnv.RATE_LIMIT_MODE = 'upstash';
        mockLimit.mockResolvedValue({ success: false, limit: 300, remaining: 0, reset: Date.now() + 5_000 });
        const check = await freshCheck();
        const result = await check(request('/api/auth/session'));
        expect(result.response?.status).toBe(429);
        expect(mockLimit).toHaveBeenCalledTimes(1);
        expect(mockLimit.mock.calls[0][1]).toBe(300);
    });

    it('falls back to the in-memory window when the Redis client cannot be built', async () => {
        mockEnv.RATE_LIMIT_MODE = 'upstash';
        mockFromEnv.mockImplementation(() => {
            throw new Error('UPSTASH_REDIS_REST_URL missing');
        });
        const check = await freshCheck();
        const result = await check(request('/api/auth/session'));
        expect(result.ok).toBe(true);
        expect(result.headers?.get('X-RateLimit-Limit')).toBe('30');
        expect(result.headers?.get('X-RateLimit-Remaining')).toBe('29');
        expect(mockLimit).not.toHaveBeenCalled();
        expect(mockLog.error).toHaveBeenCalledWith('Failed to initialize Upstash Redis', {
            component: 'rate-limit',
            err: 'Error: UPSTASH_REDIS_REST_URL missing',
        });
    });

    it('fails open when the limiter throws', async () => {
        mockEnv.RATE_LIMIT_MODE = 'upstash';
        mockLimit.mockRejectedValue(new Error('upstash offline'));
        const check = await freshCheck();
        await expect(check(request('/api/auth/csrf'))).resolves.toEqual({ ok: true });
        expect(mockLog.error).toHaveBeenCalledWith('Rate limit exception, failing open', {
            component: 'rate-limit',
            err: 'Error: upstash offline',
        });
    });
});

describe('checkAuthRateLimit in memory mode', () => {
    it('counts the session probe in the medium tier, keyed by the first forwarded address', async () => {
        mockEnv.RATE_LIMIT_MODE = 'memory';
        const check = await freshCheck();
        const first = await check(request('/api/auth/session', { 'x-forwarded-for': '203.0.113.7, 10.0.0.1' }));
        expect(first.headers?.get('X-RateLimit-Limit')).toBe('30');
        expect(first.headers?.get('X-RateLimit-Remaining')).toBe('29');
        // The same client behind a different proxy hop shares the budget.
        const second = await check(request('/api/auth/session', { 'x-forwarded-for': '203.0.113.7, 10.0.0.2' }));
        expect(second.headers?.get('X-RateLimit-Remaining')).toBe('28');
        expect(mockFromEnv).not.toHaveBeenCalled();
    });

    it('reads a request with no forwarded address as 127.0.0.1', async () => {
        mockEnv.RATE_LIMIT_MODE = 'memory';
        const check = await freshCheck();
        await check(request('/api/auth/providers'));
        const local = await check(request('/api/auth/providers', { 'x-forwarded-for': '127.0.0.1' }));
        expect(local.headers?.get('X-RateLimit-Limit')).toBe('60');
        expect(local.headers?.get('X-RateLimit-Remaining')).toBe('58');
    });
});
