/**
 * THE EDGE LIMITERS' IN-PROCESS STORES STAY BOUNDED.
 *
 * An entry is freed once its window has passed, on a later caller's turn, and a
 * store never holds more than its cap whatever keys arrive. Nothing schedules a
 * timer to do it.
 */
import { NextRequest } from 'next/server';
import { createWindowCounters, edgeClientIp } from '@/lib/rate-limit/window-counters';
import {
    _apiReadRateLimitKeyCount,
    _clearApiReadRateLimitMemory,
    checkApiReadRateLimit,
} from '@/lib/rate-limit/apiReadRateLimit';
import {
    _authRateLimitKeyCount,
    _clearAuthRateLimitMemory,
    checkAuthRateLimit,
} from '@/lib/rate-limit/authRateLimit';

const BUDGET = { limit: 2, windowMs: 60_000 };
const SAVED = { ...process.env };

function request(ip: string, path = '/api/auth/signin'): NextRequest {
    return new NextRequest(`http://localhost${path}`, { headers: new Headers({ 'x-forwarded-for': ip }) });
}

beforeEach(() => {
    jest.useFakeTimers();
    process.env.RATE_LIMIT_ENABLED = '1';
    process.env.RATE_LIMIT_MODE = 'memory';
    delete process.env.AUTH_TEST_MODE;
    delete process.env.NEXT_TEST_MODE;
    _clearApiReadRateLimitMemory();
    _clearAuthRateLimitMemory();
});

afterEach(() => {
    jest.useRealTimers();
    process.env = { ...SAVED };
});

describe('createWindowCounters', () => {
    it('counts inside a window and starts again after it', () => {
        const counters = createWindowCounters();
        expect(counters.hit('k', BUDGET)).toMatchObject({ ok: true, remaining: 1, retryAfter: 0 });
        expect(counters.hit('k', BUDGET).ok).toBe(true);
        const refused = counters.hit('k', BUDGET);
        expect(refused).toMatchObject({ ok: false, remaining: 0 });
        expect(refused.retryAfter).toBeGreaterThanOrEqual(1);

        jest.advanceTimersByTime(60_001);
        expect(counters.hit('k', BUDGET).ok).toBe(true);
    });

    it('frees keys whose window has passed on another key\'s turn, with no timer', () => {
        const counters = createWindowCounters();
        for (let i = 0; i < 500; i += 1) counters.hit(`k${i}`, BUDGET);
        expect(counters.size()).toBe(500);
        expect(jest.getTimerCount()).toBe(0);

        jest.advanceTimersByTime(60_001);
        counters.hit('later', BUDGET);
        expect(counters.size()).toBe(1);
    });

    it('never holds more than its cap, and lets the least recently used key go first', () => {
        const counters = createWindowCounters(3);
        counters.hit('a', BUDGET);
        counters.hit('b', BUDGET);
        counters.hit('c', BUDGET);
        counters.hit('a', BUDGET); // a is now the most recently used
        counters.hit('d', BUDGET);
        expect(counters.size()).toBe(3);
        // a kept its count; b was the one let go.
        expect(counters.hit('a', BUDGET).ok).toBe(false);
        expect(counters.hit('b', BUDGET).remaining).toBe(1);
        for (let i = 0; i < 1_000; i += 1) counters.hit(`flood-${i}`, BUDGET);
        expect(counters.size()).toBe(3);
    });
});

describe('the edge limiters', () => {
    it('the read tier frees its keys', async () => {
        for (let i = 0; i < 300; i += 1) await checkApiReadRateLimit(request(`10.0.${i >> 8}.${i & 255}`), null, 'trust');
        expect(_apiReadRateLimitKeyCount()).toBe(300);
        jest.advanceTimersByTime(61_000);
        await checkApiReadRateLimit(request('10.9.9.9'), null, 'trust');
        expect(_apiReadRateLimitKeyCount()).toBe(1);
    });

    it('the sign-in tier frees its keys, and an address over its ceiling opens no more of them', async () => {
        for (let i = 0; i < 400; i += 1) {
            const req = request('10.1.1.1');
            req.headers.set('user-agent', `agent-${i}`);
            await checkAuthRateLimit(req);
        }
        // One address key and at most the ceiling's worth of client keys.
        expect(_authRateLimitKeyCount()).toBeLessThanOrEqual(101);
        jest.advanceTimersByTime(61_000);
        await checkAuthRateLimit(request('10.2.2.2'));
        expect(_authRateLimitKeyCount()).toBe(2);
    });

    it('cuts a header that is not an address to an address\'s length', () => {
        const headers = new Headers({ 'x-forwarded-for': 'x'.repeat(5_000) });
        expect(edgeClientIp(headers)).toHaveLength(64);
    });
});
