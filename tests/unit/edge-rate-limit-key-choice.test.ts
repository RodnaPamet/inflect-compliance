/**
 * AN EDGE BUDGET CANNOT BE RENEWED BY CHANGING THE REQUEST'S OWN TEXT.
 *
 * The anonymous edge surfaces are metered before anybody has proved who they
 * are, so everything but the client address is text the caller typed: a slug, an
 * id, a bearer value, a user agent. Each case sends one address past the budget
 * while varying that text on every request, through the real middleware and the
 * real limiters, and expects the budget to hold.
 */
import { NextRequest } from 'next/server';

jest.mock('next-auth/jwt', () => ({ getToken: jest.fn().mockResolvedValue(null) }));

import middleware from '../../src/middleware';
import { API_READ_LIMIT } from '@/lib/security/rate-limit';
import { _clearApiReadRateLimitMemory } from '@/lib/rate-limit/apiReadRateLimit';

const SAVED = { ...process.env };

let warnSpy: jest.SpyInstance;

beforeEach(() => {
    process.env.RATE_LIMIT_ENABLED = '1';
    process.env.RATE_LIMIT_MODE = 'memory';
    delete process.env.AUTH_TEST_MODE;
    delete process.env.NEXT_TEST_MODE;
    process.env.EDGE_LOGGER_IN_TEST = '1';
    _clearApiReadRateLimitMemory();
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
    warnSpy.mockRestore();
    process.env = { ...SAVED };
});

type Shape = { method?: string; path: string; headers?: Record<string, string> };

async function send(ip: string, shape: Shape): Promise<number> {
    const req = new NextRequest(`http://localhost:3000${shape.path}`, {
        method: shape.method ?? 'GET',
        headers: new Headers({ 'x-forwarded-for': ip, ...shape.headers }),
    });
    const res = await middleware(req, {} as never);
    return res?.status ?? 200;
}

const SURFACES: ReadonlyArray<[string, string, (n: number) => Shape]> = [
    ['the trust center page, whatever slug is named', '203.0.113.11', (n) => ({ path: `/trust/slug-${n}` })],
    ['the trust center API, whatever slug is named', '203.0.113.12', (n) => ({
        method: 'POST', path: `/api/trust/slug-${n}/access-request`,
    })],
    ['the device report, whatever bearer is presented', '203.0.113.13', (n) => ({
        method: 'POST', path: '/api/t/acme/devices/report',
        headers: { authorization: `Bearer icdt_${n}${'x'.repeat(40)}` },
    })],
    ['the device report, whatever workspace is named', '203.0.113.14', (n) => ({
        method: 'POST', path: `/api/t/ws-${n}/devices/report`,
        headers: { authorization: `Bearer ${n}-icdt` },
    })],
    ['the vendor questionnaire page, whatever id is named', '203.0.113.15', (n) => ({
        path: `/vendor-assessment/id-${n}?t=x`,
    })],
    ['the vendor questionnaire API, whatever id is named', '203.0.113.16', (n) => ({
        path: `/api/vendor-assessment/id-${n}`,
    })],
    ['a PM public form page, whatever form is named', '203.0.113.18', (n) => ({ path: `/pm-forms/${String(n).padStart(22, 'a')}` })],
    ['a PM public form submit, whatever form is named', '203.0.113.19', (n) => ({
        method: 'POST', path: `/api/pm-intake/forms/${String(n).padStart(22, 'a')}`,
    })],
    ['a PM public link, whatever token is guessed', '203.0.113.21', (n) => ({ path: `/pm-share/${String(n).padStart(43, 'a')}` })],
    ['a picture of a PM public link, whatever is guessed', '203.0.113.22', (n) => ({ path: `/api/pm-share/${String(n).padStart(43, 'a')}/pictures/${String(n).padStart(22, 'b')}` })],
    ['a tenant API call, whatever API key is presented', '203.0.113.17', (n) => ({
        path: '/api/t/acme/risks', headers: { authorization: `Bearer iflk_${String(n).padStart(48, 'a')}` },
    })],
];

describe('anonymous edge surfaces — one address, one budget', () => {
    it.each(SURFACES)('%s', async (_label, ip, shape) => {
        for (let n = 0; n < API_READ_LIMIT.maxAttempts; n += 1) {
            expect(await send(ip, shape(n))).not.toBe(429);
        }
        expect(await send(ip, shape(API_READ_LIMIT.maxAttempts))).toBe(429);
        // Another address is untouched.
        expect(await send('198.51.100.9', shape(0))).not.toBe(429);
    });

    it('logs no presented credential when a device report is refused', async () => {
        const bearer = 'icdt_SENSITIVEVALUE0123456789';
        for (let n = 0; n <= API_READ_LIMIT.maxAttempts; n += 1) {
            await send('203.0.113.20', {
                method: 'POST', path: '/api/t/acme/devices/report',
                headers: { authorization: `Bearer ${bearer}` },
            });
        }
        expect(warnSpy).toHaveBeenCalled();
        const logged = JSON.stringify(warnSpy.mock.calls);
        expect(logged).not.toContain(bearer.slice(0, 12));
    });
});

describe('sign-in endpoints — a changed user agent does not renew the budget', () => {
    it('holds one address to a ceiling whatever user agents it sends', async () => {
        const statuses: number[] = [];
        for (let n = 0; n < 150; n += 1) {
            statuses.push(await send('203.0.113.30', {
                method: 'POST', path: '/api/auth/signin/google', headers: { 'user-agent': `agent-${n}` },
            }));
        }
        expect(statuses).toContain(429);
        // Colleagues behind one address, each with their own browser, still sign in.
        expect(statuses.slice(0, 60)).not.toContain(429);
    });
});
