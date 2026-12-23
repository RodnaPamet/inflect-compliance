/* eslint-disable @typescript-eslint/no-explicit-any -- middleware test harness
 * mirrors the pattern in tests/unit/cors.test.ts (NextRequest fixtures + mocked
 * rate-limiters + getToken). */
/**
 * H1 — reachability through the REAL middleware with NO session cookie.
 *
 * A device agent (Bearer device token) and an anonymous Trust Center visitor
 * have no NextAuth cookie, so `getToken()` is null. Before H1 the middleware
 * returned a blanket 401 for any `/api/*` with no token — these routes never
 * reached their in-handler auth. This proves the public matcher lets them
 * through (pass-through, not 401) while a normal tenant API route stays 401.
 */
import { NextRequest } from 'next/server';

jest.mock('../../src/lib/rate-limit/authRateLimit', () => ({
    checkAuthRateLimit: jest.fn().mockResolvedValue({ ok: true }),
}));
jest.mock('../../src/lib/rate-limit/apiReadRateLimit', () => ({
    checkApiReadRateLimit: jest.fn().mockResolvedValue({ ok: true }),
    isApiReadRateLimited: jest.fn().mockReturnValue(false),
    extractTenantSlug: jest.fn().mockReturnValue(null),
}));
jest.mock('next-auth/jwt', () => ({
    getToken: jest.fn().mockResolvedValue(null), // no session cookie
}));

import middleware from '../../src/middleware';
import { checkApiReadRateLimit } from '../../src/lib/rate-limit/apiReadRateLimit';

function req(method: string, pathname: string, headers: Record<string, string> = {}) {
    return new NextRequest(`http://localhost:3000${pathname}`, { method, headers: new Headers(headers) });
}

describe('middleware reachability — token/slug-authed public API routes (H1)', () => {
    beforeEach(() => jest.clearAllMocks());

    it.each([
        ['POST', '/api/t/acme/devices/report', { authorization: 'Bearer icdt_testtoken123456' }],
        ['POST', '/api/trust/acme/access-request', {}],
        ['GET', '/api/trust/download/sometoken123', {}],
        ['POST', '/api/pm-intake/forms/AbCdEfGhIjKlMnOpQrStUv', {}],
        ['POST', '/api/pm-intake/confirm', {}],
        ['POST', '/api/pm-email/resend', { 'svix-id': 'msg_1' }],
        ['POST', '/api/pm-chat/slack/events', { 'x-slack-signature': 'v0=0' }],
        ['POST', '/api/pm-chat/slack/interactions', { 'x-slack-signature': 'v0=0' }],
        ['POST', '/api/pm-chat/slack/commands', { 'x-slack-signature': 'v0=0' }],
        ['POST', '/api/pm-chat/slack/options', { 'x-slack-signature': 'v0=0' }],
    ])('%s %s reaches the handler (not 401) with no session cookie', async (method, path, headers) => {
        const res = await middleware(req(method, path, headers), {} as any);
        expect(res.status).not.toBe(401);
    });

    it('a normal tenant API route with no cookie is still blocked (401)', async () => {
        const res = await middleware(req('GET', '/api/t/acme/risks'), {} as any);
        expect(res.status).toBe(401);
    });

    it('the public API surfaces are edge-rate-limited before reaching the handler', async () => {
        await middleware(req('POST', '/api/trust/acme/access-request'), {} as any);
        await middleware(req('POST', '/api/t/acme/devices/report', { authorization: 'Bearer icdt_x' }), {} as any);
        // Both public surfaces consulted the edge limiter.
        const keys = (checkApiReadRateLimit as jest.Mock).mock.calls.map((c) => c[2]);
        expect(keys.some((k: string) => k.startsWith('apitrust:'))).toBe(true);
        expect(keys.some((k: string) => k.startsWith('devreport:'))).toBe(true);
    });

    // P08.3d: a customer's booking link page has no session, is limited by
    // address before it renders, and the limiter never keeps the token.
    it('a CRM booking link page reaches its page with no session, limited by address alone', async () => {
        const token = 'cbk_' + 'A'.repeat(43);
        const res = await middleware(req('GET', `/crm-booking/${token}`), {} as any);
        expect(res.status).not.toBe(401);
        expect(res.headers.get('location')).toBeNull();
        const keys = (checkApiReadRateLimit as jest.Mock).mock.calls.map((c) => c[2] as string);
        expect(keys).toEqual(['crmbookingpage']);
        expect(keys.some((k) => k.includes(token))).toBe(false);
    });

    // Islestone module A9b: a PM public intake form's submit is metered by
    // address and form, the confirmation by address alone, and a path under
    // the root that is neither stays closed.
    it('the PM public intake posts are metered before they reach their handlers, and refused over the limit', async () => {
        const id = 'AbCdEfGhIjKlMnOpQrStUv';
        await middleware(req('POST', `/api/pm-intake/forms/${id}`), {} as any);
        await middleware(req('POST', '/api/pm-intake/forms/guess'), {} as any);
        await middleware(req('POST', '/api/pm-intake/confirm'), {} as any);
        expect((checkApiReadRateLimit as jest.Mock).mock.calls.map((c) => c[2])).toEqual([`pmintakeform:${id}`, 'pmintakeform:invalid', 'pmintakeconfirm']);

        (checkApiReadRateLimit as jest.Mock).mockResolvedValueOnce({ ok: false, response: new Response(null, { status: 429 }) });
        expect((await middleware(req('POST', `/api/pm-intake/forms/${id}`), {} as any)).status).toBe(429);
        expect((await middleware(req('GET', '/api/pm-intake/forms'), {} as any)).status).toBe(401);
        expect((await middleware(req('GET', `/api/pm-intake/forms/${id}/requests`), {} as any)).status).toBe(401);
    });

    // A9c, A38b, A38c: only the receivers' own paths are open under their roots.
    it("a path beside the PM inbound email webhook or Slack's is still blocked", async () => {
        for (const path of ['/api/pm-email', '/api/pm-email/other', '/api/pm-email/resend/x', '/api/pm-chat/slack', '/api/pm-chat/slack/events/x']) {
            expect((await middleware(req('POST', path), {} as any)).status).toBe(401);
        }
        for (const path of ['/api/pm-chat/slack/callback', '/api/pm-chat/slack/identity-callback']) {
            expect((await middleware(req('GET', path), {} as any)).status).toBe(401);
        }
    });

    // A9b2: the pages those posts come from share their meters.
    it('the PM public intake pages reach their pages with no session, metered with their posts', async () => {
        const id = 'AbCdEfGhIjKlMnOpQrStUv';
        const token = 'C'.repeat(43);
        for (const path of [`/pm-forms/${id}`, `/pm-forms/confirm/${token}?lang=bg`]) {
            const res = await middleware(req('GET', path), {} as any);
            expect(res.status).not.toBe(401);
            expect(res.headers.get('location')).toBeNull();
        }
        const keys = (checkApiReadRateLimit as jest.Mock).mock.calls.map((c) => c[2] as string);
        expect(keys).toEqual([`pmintakeform:${id}`, 'pmintakeconfirm']);

        (checkApiReadRateLimit as jest.Mock).mockResolvedValueOnce({ ok: false, response: new Response(null, { status: 429 }) });
        expect((await middleware(req('GET', `/pm-forms/${id}`), {} as any)).status).toBe(429);
    });

    it('a CRM booking link page over its limit is refused before it renders', async () => {
        const limited = new Response(null, { status: 429 });
        (checkApiReadRateLimit as jest.Mock).mockResolvedValueOnce({ ok: false, response: limited });
        const res = await middleware(req('GET', `/crm-booking/cbk_${'B'.repeat(43)}`), {} as any);
        expect(res.status).toBe(429);
    });
});
