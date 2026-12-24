/**
 * Calendar sync's OAuth pieces and its request layer (Islestone module A18a;
 * Islestone's `tests/unit/calendar-sync/token-and-state.test.ts`, sub-phase
 * 3.3b, same licensor; its decisions 228, 229, 234, 236 and 237), over
 * Platform's token client and transport: the authorize URLs (the module's
 * narrow Google scope, never openid, email or profile), the refresh asking the
 * same scope and persisting a rotated pair before it is used, the statuses told
 * apart, a creation never sent twice inside a call, every request on its
 * provider's fixed origin, what an event carries, the sealed state and its
 * single use, the switch, and the production start-up check.
 *
 * The providers are faked at the fetch seam: no request leaves the process.
 */
const mockRedisSet = jest.fn();
let mockRedis: { set: typeof mockRedisSet } | null = { set: mockRedisSet };
jest.mock('@/lib/redis', () => ({ __esModule: true, getRedis: () => mockRedis }));

import { IntegrationAuthError, IntegrationRateLimitedError } from '@/app-layer/integrations/http-resilience';
import { ProviderHttpError } from '@/app-layer/integrations/providers/pm-calendar/errors';
import { providerRequests, providerUrlAllowed } from '@/app-layer/integrations/providers/pm-calendar/provider-http';
import { calendarAuthorizeUrl, calendarScopesOf, connectionTokens, freshTokens, parseCalendarToken } from '@/app-layer/integrations/providers/pm-calendar/token';
import { googleEventBody, graphEventBody } from '@/app-layer/integrations/providers/pm-calendar/writer';
import { claimStateNonce, newStateNonce, sealCalendarState, STATE_MAX_AGE_MS, stateMatches, unsealCalendarState } from '@/lib/pm/calendar-sync/oauth-state';
import { isPmCalendarSyncOpen } from '@/lib/pm/calendar-sync/switch';
import { checkProductionPmCalendarSync } from '@/lib/security/startup-pm-calendar-sync-check';

const DIRECTORY = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const GOOGLE_SCOPE = 'https://www.googleapis.com/auth/calendar.app.created';
const GOOGLE_EVENTS = 'https://www.googleapis.com/calendar/v3/calendars/c/events';
const realFetch = global.fetch;
let calls: Array<{ url: string; init: RequestInit }>;

function answer(status: number, body: unknown = {}, headers: Record<string, string> = {}) {
    return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}
function fakeFetch(respond: (url: string, init: RequestInit) => Response) {
    calls = [];
    global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init: init ?? {} });
        return respond(String(input), init ?? {});
    }) as typeof fetch;
}
/** Requests over a token used as it is, with no waiting between attempts. */
const requests = (provider: 'GOOGLE' | 'MICROSOFT', tokens = freshTokens({ accessToken: 'at', refreshToken: 'rt', expiresAt: 0 })) =>
    providerRequests(provider, tokens, { sleepImpl: async () => undefined });
const failure = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e);

beforeEach(() => fakeFetch(() => answer(200)));
afterEach(() => {
    global.fetch = realFetch;
});

describe('the authorize URLs', () => {
    it('Google: calendar.app.created alone, PKCE S256, offline, and no include_granted_scopes', () => {
        const url = new URL(calendarAuthorizeUrl({ provider: 'GOOGLE', redirectUri: 'https://isl.test/api/pm-calendar/callback', state: 's', codeChallenge: 'chal' }));
        expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
        expect(Object.fromEntries(url.searchParams)).toMatchObject({ scope: GOOGLE_SCOPE, code_challenge: 'chal', code_challenge_method: 'S256', access_type: 'offline', state: 's' });
        expect(url.searchParams.has('include_granted_scopes')).toBe(false);
    });

    it("Microsoft: offline_access Calendars.ReadWrite at the organisation's directory", () => {
        const url = new URL(calendarAuthorizeUrl({ provider: 'MICROSOFT', redirectUri: 'https://isl.test/cb', state: 's', codeChallenge: 'c', entraTenantId: DIRECTORY }));
        expect(url.origin + url.pathname).toBe(`https://login.microsoftonline.com/${DIRECTORY}/oauth2/v2.0/authorize`);
        expect(url.searchParams.get('scope')).toBe('offline_access Calendars.ReadWrite');
    });

    it('never asks openid, email or profile', () => {
        const asked = [...calendarScopesOf('GOOGLE'), ...calendarScopesOf('MICROSOFT')];
        expect(asked).toEqual([GOOGLE_SCOPE, 'offline_access', 'Calendars.ReadWrite']);
    });
});

describe("a connection's tokens", () => {
    it('refreshes with the same scope, persists the pair before it is used, and keeps a refresh token Google does not rotate', async () => {
        fakeFetch(() => answer(200, { access_token: 'new', expires_in: 3600 }));
        const persisted: unknown[] = [];
        const tokens = connectionTokens({ accessToken: 'old', refreshToken: 'rt1', expiresAt: 1 }, { provider: 'GOOGLE', persist: async (t) => void persisted.push(t) });
        expect(await tokens.current()).toBe('new');
        expect(persisted).toEqual([expect.objectContaining({ accessToken: 'new', refreshToken: 'rt1' })]);
        expect(new URLSearchParams(String(calls[0]!.init.body)).get('scope')).toBe(GOOGLE_SCOPE);
        // Fresh now: no second refresh.
        expect(await tokens.current()).toBe('new');
        expect(calls).toHaveLength(1);
    });

    it('a second refresh in one run uses the token Microsoft rotated in, at the directory', async () => {
        let n = 1;
        fakeFetch(() => answer(200, { access_token: `at${n}`, refresh_token: `rt${++n}`, expires_in: 3600 }));
        const tokens = connectionTokens({ accessToken: 'old', refreshToken: 'rt1', expiresAt: 1 }, { provider: 'MICROSOFT', entraTenantId: DIRECTORY, persist: async () => undefined });
        await tokens.current();
        await tokens.refresh();
        expect(calls.map((c) => new URLSearchParams(String(c.init.body)).get('refresh_token'))).toEqual(['rt1', 'rt2']);
        expect(calls[0]!.url).toBe(`https://login.microsoftonline.com/${DIRECTORY}/oauth2/v2.0/token`);
    });

    it('a withdrawn grant is terminal, and its message carries nothing of the provider’s text', async () => {
        fakeFetch(() => answer(400, { error: 'invalid_grant', error_description: 'Token revoked for someone@example.com' }));
        const err = await failure(connectionTokens({ accessToken: 'a', refreshToken: 'r', expiresAt: 1 }, { provider: 'GOOGLE', persist: async () => undefined }).current());
        expect(err).toBeInstanceOf(IntegrationAuthError);
        expect((err as Error).message).not.toMatch(/someone@example\.com|Token revoked/);
    });

    it('a stored blob parses back; anything else is no token', () => {
        expect(parseCalendarToken(JSON.stringify({ accessToken: 'a', refreshToken: 'r', expiresAt: 1 }))).toEqual({ accessToken: 'a', refreshToken: 'r', expiresAt: 1 });
        expect([null, '', '{"accessToken":1}', 'not json'].map(parseCalendarToken)).toEqual([null, null, null, null]);
    });
});

describe('the request layer', () => {
    it('a 401 is retried once with a refreshed token, then terminal; a 403 is terminal; a 429 and a Google quota 403 are throttles', async () => {
        fakeFetch(() => answer(401));
        expect(await failure(requests('GOOGLE')('GET', GOOGLE_EVENTS))).toBeInstanceOf(IntegrationAuthError);
        expect(calls).toHaveLength(2);
        fakeFetch(() => answer(403));
        expect(await failure(requests('MICROSOFT')('GET', 'https://graph.microsoft.com/v1.0/me/calendars'))).toBeInstanceOf(IntegrationAuthError);
        fakeFetch(() => answer(429));
        expect(await failure(requests('MICROSOFT')('GET', 'https://graph.microsoft.com/v1.0/me/calendars'))).toBeInstanceOf(IntegrationRateLimitedError);
        fakeFetch(() => answer(403, { error: { errors: [{ reason: 'rateLimitExceeded' }] } }));
        expect(await failure(requests('GOOGLE')('GET', GOOGLE_EVENTS))).toBeInstanceOf(IntegrationRateLimitedError);
    });

    it("a server error is one event's failure; a 404 and a 409 are answers", async () => {
        fakeFetch(() => answer(503));
        expect(await failure(requests('GOOGLE')('GET', GOOGLE_EVENTS))).toEqual(new ProviderHttpError(503));
        fakeFetch(() => answer(404));
        expect(await requests('GOOGLE')('GET', GOOGLE_EVENTS)).toMatchObject({ status: 404, ok: false });
        fakeFetch(() => answer(409));
        expect(await requests('GOOGLE')('POST', GOOGLE_EVENTS, {})).toMatchObject({ status: 409, ok: false });
    });

    it('a creation with no answer, or a server error for one, is sent once; a read and a change may be sent again', async () => {
        const dropped = () => {
            throw new TypeError('fetch failed: the connection dropped');
        };
        const sent: Record<string, number> = {};
        for (const method of ['POST', 'GET', 'PATCH'] as const) {
            fakeFetch(dropped);
            expect(await failure(requests('GOOGLE')(method, GOOGLE_EVENTS))).toBeInstanceOf(TypeError);
            sent[method] = calls.length;
        }
        expect(sent).toEqual({ POST: 1, GET: 2, PATCH: 2 });
        fakeFetch(() => answer(500));
        expect(await failure(requests('GOOGLE')('POST', GOOGLE_EVENTS, {}))).toEqual(new ProviderHttpError(500));
        expect(calls).toHaveLength(1);
        // A throttle says nothing was made: sent again.
        fakeFetch(() => (calls.length === 1 ? answer(429) : answer(200, { id: 'e' })));
        expect(await requests('GOOGLE')('POST', GOOGLE_EVENTS, {})).toMatchObject({ status: 200 });
    });

    it("sends nothing anywhere but the provider's own fixed origin", async () => {
        const elsewhere = ['https://evil.example/x', 'http://www.googleapis.com/x', 'https://www.googleapis.com.evil.example/', 'https://user:pw@www.googleapis.com/', 'https://www.googleapis.com:8443/', 'https://graph.microsoft.com/v1.0/me', 'nonsense'];
        expect(elsewhere.filter((url) => providerUrlAllowed('GOOGLE', url))).toEqual([]);
        for (const url of elsewhere) await expect(requests('GOOGLE')('GET', url)).rejects.toThrow(/fixed origin/);
        expect(calls).toHaveLength(0);
        expect(providerUrlAllowed('GOOGLE', GOOGLE_EVENTS)).toBe(true);
    });
});

describe('what an event carries', () => {
    const e = { kind: 'WORK_ITEM' as const, sourceId: 'w1', title: 'Fix login', dueDate: '2026-12-10', link: 'https://isl.test/t/acme/pm/work-items/ISL-12' };

    it('Google: the title, one link as the whole description, an all-day private free event, the client id; nothing else', () => {
        expect(googleEventBody('a'.repeat(40), e)).toEqual({
            summary: 'Fix login',
            description: e.link,
            start: { date: '2026-12-10' },
            end: { date: '2026-12-11' },
            transparency: 'transparent',
            visibility: 'private',
            extendedProperties: { private: { islestone: 'a'.repeat(40) } },
        });
    });

    it('Graph: the subject, the link as plain text, all-day private free; nothing else', () => {
        expect(graphEventBody(e)).toEqual({
            subject: 'Fix login',
            body: { contentType: 'text', content: e.link },
            start: { dateTime: '2026-12-10T00:00:00', timeZone: 'UTC' },
            end: { dateTime: '2026-12-11T00:00:00', timeZone: 'UTC' },
            isAllDay: true,
            sensitivity: 'private',
            showAs: 'free',
        });
    });
});

describe('the sealed state', () => {
    const base = { tenantSlug: 'acme', userId: 'user_1', provider: 'GOOGLE' as const, verifier: 'v'.repeat(64) };

    it('round-trips, and matches its own nonce alone', () => {
        const nonce = newStateNonce();
        const state = unsealCalendarState(sealCalendarState({ ...base, nonce }, 1_000), 2_000);
        expect(state).toMatchObject({ ...base, nonce });
        expect([nonce, `${nonce}x`, '', null].map((n) => stateMatches(n, state!))).toEqual([true, false, false, false]);
    });

    it('refuses a tampered payload, an old or future cookie, a missing verifier and garbage', () => {
        const nonce = newStateNonce();
        const sealed = sealCalendarState({ ...base, nonce }, 1_000);
        const [payload, mac] = sealed.split('.');
        const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload!, 'base64url').toString()), userId: 'user_2' })).toString('base64url');
        const refused = [
            unsealCalendarState(`${forged}.${mac}`, 2_000),
            unsealCalendarState(sealed, 1_000 + STATE_MAX_AGE_MS + 1),
            unsealCalendarState(sealed, 500),
            unsealCalendarState(sealCalendarState({ ...base, nonce, verifier: '' }, 1_000), 2_000),
            unsealCalendarState(sealCalendarState({ ...base, nonce, tenantSlug: '../other' }, 1_000), 2_000),
            unsealCalendarState('garbage'),
            unsealCalendarState(undefined),
        ];
        expect(refused.filter((s) => s !== null)).toEqual([]);
    });

    it('its nonce is claimed once; a Redis that says no, fails or is absent refuses', async () => {
        mockRedisSet.mockResolvedValueOnce('OK').mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('down'));
        expect([await claimStateNonce('n'), await claimStateNonce('n'), await claimStateNonce('n')]).toEqual([true, false, false]);
        expect(mockRedisSet).toHaveBeenCalledWith('pm-calendar-oauth-state:n', '1', 'PX', STATE_MAX_AGE_MS, 'NX');
        mockRedis = null;
        expect(await claimStateNonce('n')).toBe(false);
    });
});

describe('PM_CALENDAR_SYNC', () => {
    it('is open only at 1', () => {
        const before = process.env.PM_CALENDAR_SYNC;
        const open = [undefined, '', '0', 'true', '1'].map((v) => {
            if (v === undefined) delete process.env.PM_CALENDAR_SYNC;
            else process.env.PM_CALENDAR_SYNC = v;
            return isPmCalendarSyncOpen();
        });
        if (before === undefined) delete process.env.PM_CALENDAR_SYNC;
        else process.env.PM_CALENDAR_SYNC = before;
        expect(open).toEqual([false, false, false, false, true]);
    });

    it('a production process refuses it without one complete sign-in app, and nothing else', () => {
        const production = { NODE_ENV: 'production', PM_CALENDAR_SYNC: '1' };
        const answers = [
            production,
            { ...production, GOOGLE_CLIENT_ID: 'x' },
            { ...production, GOOGLE_CLIENT_ID: 'your-google-client-id', GOOGLE_CLIENT_SECRET: 'x' },
            { ...production, MICROSOFT_CLIENT_ID: 'x', MICROSOFT_CLIENT_SECRET: 'y' }, // pragma: allowlist secret
            { NODE_ENV: 'production' },
            { NODE_ENV: 'development', PM_CALENDAR_SYNC: '1' },
        ].map((env) => checkProductionPmCalendarSync(env).ok);
        expect(answers).toEqual([false, false, false, true, true, true]);
    });
});
