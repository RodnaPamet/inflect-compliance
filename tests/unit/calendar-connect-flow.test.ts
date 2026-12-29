/**
 * The personal calendar connect round trip: bound to its browser, its person
 * and its PKCE verifier, and ending in a redirect whatever happens.
 *
 * Four properties, each of which regressed silently before #5937:
 *
 *   PKCE       the authorize URL carries an S256 challenge and the exchange
 *              sends the verifier — read from the sealed flow cookie, never the
 *              URL. A flow whose cookie is absent, forged, expired, for another
 *              state, or carries no usable verifier spends no code.
 *   PERSON     the callback refuses a session other than the one that started
 *              the flow, so one person's token is never filed under another.
 *   REDIRECT   every failure lands on `/t/<slug>/calendar?calendar=<outcome>`
 *              (or the workspace picker when nothing signed names a workspace),
 *              never the API wrapper's JSON body.
 *   FEED       a person who connected for a module's feed comes back to that
 *              module's page, and the module is asked again before anything is
 *              spent or stored (owner decision 825: one callback for them all).
 *   ORIGIN     the redirect uses `resolvePublicOrigin`, as the connect route's
 *              `redirect_uri` does, not the container's own origin.
 *
 * The provider is never contacted: `exchangeCalendarCode` and the calendar at
 * the provider are replaced, the module's feed is a stand-in, and the real flow sealing (`oauth-flow.ts`) runs against the test AUTH_SECRET.
 */
import { NextRequest, NextResponse } from 'next/server';

jest.mock('@/lib/errors/api', () => ({
    withApiErrorHandling: (handler: unknown) => handler,
}));
jest.mock('@/lib/security/permission-middleware', () => ({
    requireAnyPermission:
        (_keys: unknown, handler: (req: unknown, route: unknown, ctx: unknown) => unknown) =>
        (req: unknown, route: unknown) =>
            handler(req, route, currentCtx()),
}));

let ctxUserId = 'u1';
const currentCtx = () => ({ tenantId: 't1', userId: ctxUserId, requestId: 'r1' });

const getTenantCtx = jest.fn(async () => currentCtx());
jest.mock('@/app-layer/context', () => ({
    getTenantCtx: (...a: unknown[]) => getTenantCtx(...(a as [])),
}));

const getConsentStates = jest.fn(async () => [
    { provider: 'outlook-calendar', granted: true, externalTenantId: 'contoso-tid' },
]);
jest.mock('@/app-layer/usecases/tenant-calendar-consent', () => ({
    getConsentStates: (...a: unknown[]) => getConsentStates(...(a as [])),
    requiresAdminConsent: (p: string) => p === 'outlook-calendar',
}));

const connectCalendar = jest.fn(async () => ({ connectionId: 'conn-1' }));
jest.mock('@/app-layer/usecases/calendar-connection-session', () => ({
    ...jest.requireActual('@/app-layer/usecases/calendar-connection-session'),
    connectCalendar: (...a: unknown[]) => connectCalendar(...(a as [])),
}));
/** The person's connections before they connect. */
let known = new Map<string, { id: string; calendarId: string | null; standing: string }>();
jest.mock('@/lib/db-context', () => ({ runInTenantContext: (_ctx: unknown, cb: (db: unknown) => unknown) => cb({}) }));

const feed = {
    assertMayTurnOn: jest.fn(async () => undefined),
    turnOn: jest.fn(async () => undefined),
    stop: jest.fn(async () => ({ removing: 0, left: 0 })),
    returnPath: (slug: string) => `/t/${slug}/pm/settings-of-mine`,
};
jest.mock('@/lib/modules/calendar-feeds', () => ({
    ...jest.requireActual('@/lib/modules/calendar-feeds'),
    loadCalendarFeed: async () => feed,
}));

const recordCalendarConnectFailure = jest.fn(async () => undefined);
jest.mock('@/app-layer/usecases/user-calendar-connection', () => ({
    ...jest.requireActual('@/app-layer/usecases/user-calendar-connection'),
    readConnectionsForFeed: async () => known,
    recordCalendarConnectFailure: (...a: unknown[]) => recordCalendarConnectFailure(...(a as [])),
}));

const exchangeCalendarCode = jest.fn(async () => ({ accessToken: 'at', refreshToken: 'rt', expiresAt: 2_000_000_000 }));
jest.mock('@/app-layer/integrations/providers/calendar/token', () => ({
    ...jest.requireActual('@/app-layer/integrations/providers/calendar/token'),
    exchangeCalendarCode: (...a: unknown[]) => exchangeCalendarCode(...(a as [])),
}));

/** The `calendar.vendor_observation` lines the callback writes (#5957). */
const observed: Array<Record<string, unknown>> = [];
jest.mock('@/lib/observability', () => ({
    ...jest.requireActual('@/lib/observability'),
    createChildLogger: () => ({
        info: (fields: Record<string, unknown>) => {
            observed.push(fields);
        },
    }),
}));

import { POST as CONNECT } from '@/app/api/t/[tenantSlug]/calendar/connect/route';
import { GET as CALLBACK } from '@/app/api/integrations/calendar/callback/route';
import {
    CALENDAR_CALLBACK_PATH,
    CALENDAR_FLOW_COOKIE,
    LEGACY_CALENDAR_STATE_COOKIE,
} from '@/app-layer/integrations/providers/calendar/oauth-flow';
import {
    CalendarCodeExchangeError,
    CalendarNoRefreshTokenError,
    pkceChallengeFor,
} from '@/app-layer/integrations/providers/calendar/token';
import { startCalendarSignIn } from '@/app-layer/usecases/calendar-connect-start';
import type { RequestContext } from '@/app-layer/types';
import { ForbiddenError } from '@/lib/errors/types';

const PUBLIC = 'https://app.example.test';
/** The container is reached at its own origin behind the proxy. */
const INTERNAL = 'http://10.0.0.5:3000';
const PROXY_HEADERS = { 'x-forwarded-host': 'app.example.test', 'x-forwarded-proto': 'https' };

type Provider = 'google-calendar' | 'outlook-calendar';

async function connect(provider: Provider) {
    const req = new NextRequest(`${INTERNAL}/api/t/acme/calendar/connect?provider=${provider}`, {
        method: 'POST',
        headers: PROXY_HEADERS,
    });
    const res = (await (CONNECT as unknown as (r: NextRequest, c: unknown) => Promise<NextResponse>)(req, {
        params: { tenantSlug: 'acme' },
    })) as NextResponse;
    const { authorizeUrl } = (await res.json()) as { authorizeUrl: string };
    const cookie = res.cookies.get(CALENDAR_FLOW_COOKIE);
    if (!cookie) throw new Error('connect set no flow cookie');
    return { authorizeUrl: new URL(authorizeUrl), cookie };
}

function flowBody(cookieValue: string): Record<string, unknown> {
    return JSON.parse(Buffer.from(cookieValue.split('.')[0], 'base64url').toString('utf8'));
}

async function callback(query: Record<string, string>, cookieValue?: string) {
    const url = new URL(`${INTERNAL}${CALENDAR_CALLBACK_PATH}`);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    const headers: Record<string, string> = { ...PROXY_HEADERS };
    if (cookieValue !== undefined) headers.cookie = `${CALENDAR_FLOW_COOKIE}=${cookieValue}`;
    const res = (await (CALLBACK as unknown as (r: NextRequest) => Promise<NextResponse>)(
        new NextRequest(url, { headers }),
    )) as NextResponse;
    const location = res.headers.get('location');
    return { res, location: location ? new URL(location) : null };
}

beforeEach(() => {
    jest.clearAllMocks();
    ctxUserId = 'u1';
    observed.length = 0;
    known = new Map();
});

describe('connect: PKCE on both providers, the verifier only in the sealed cookie', () => {
    it.each(['google-calendar', 'outlook-calendar'] as const)('%s', async (provider) => {
        const { authorizeUrl, cookie } = await connect(provider);
        const flow = flowBody(cookie.value);

        expect(authorizeUrl.searchParams.get('code_challenge_method')).toBe('S256');
        expect(authorizeUrl.searchParams.get('code_challenge')).toBe(pkceChallengeFor(String(flow.codeVerifier)));
        // The state the provider gets is the flow's id, and the verifier is
        // nowhere in the URL.
        expect(authorizeUrl.searchParams.get('state')).toBe(flow.id);
        expect(authorizeUrl.toString()).not.toContain(String(flow.codeVerifier));
        // The redirect_uri is built from the PUBLIC origin.
        expect(authorizeUrl.searchParams.get('redirect_uri')).toBe(`${PUBLIC}${CALENDAR_CALLBACK_PATH}`);

        expect(flow).toMatchObject({ tenantSlug: 'acme', provider, userId: 'u1' });
        expect(cookie.httpOnly).toBe(true);
        expect(cookie.path).toBe(CALENDAR_CALLBACK_PATH);
        expect(cookie.sameSite).toBe('lax');
    });
});

describe('callback: the verifier comes from the flow and is checked on return', () => {
    it.each(['google-calendar', 'outlook-calendar'] as const)(
        '%s: a bound flow exchanges with the SEALED verifier and redirects connected',
        async (provider) => {
            const { authorizeUrl, cookie } = await connect(provider);
            const { location } = await callback(
                { state: authorizeUrl.searchParams.get('state')!, code: 'the-code', scope: 'a b' },
                cookie.value,
            );
            const flow = flowBody(cookie.value);
            expect(exchangeCalendarCode).toHaveBeenCalledTimes(1);
            expect(exchangeCalendarCode.mock.calls[0]).toEqual([
                expect.objectContaining({
                    provider,
                    code: 'the-code',
                    codeVerifier: flow.codeVerifier,
                    redirectUri: `${PUBLIC}${CALENDAR_CALLBACK_PATH}`,
                }),
            ]);
            expect(connectCalendar).toHaveBeenCalledTimes(1);
            expect(connectCalendar.mock.calls[0]).toEqual([
                expect.objectContaining({ userId: 'u1' }),
                { provider, token: expect.objectContaining({ refreshToken: 'rt' }), feed: 'deadlines', scopesGranted: ['a', 'b'] },
            ]);
            expect(feed.turnOn).not.toHaveBeenCalled();
            expect(location?.origin).toBe(PUBLIC);
            expect(location?.pathname).toBe('/t/acme/calendar');
            expect(location?.searchParams.get('calendar')).toBe('connected');
        },
    );

    it('the flow cookie is spent on success', async () => {
        const { authorizeUrl, cookie } = await connect('google-calendar');
        const { res } = await callback({ state: authorizeUrl.searchParams.get('state')!, code: 'c' }, cookie.value);
        const spent = res.cookies.get(CALENDAR_FLOW_COOKIE);
        expect(spent?.value).toBe('');
        expect(spent?.maxAge).toBe(0);
        // The pre-hardening cookie lived at `/`; an expiry with no path would
        // be scoped to the callback's directory and leave it in place.
        const legacy = res.cookies.get(LEGACY_CALENDAR_STATE_COOKIE);
        expect(legacy?.value).toBe('');
        expect(legacy?.path).toBe('/');
        expect(legacy?.maxAge).toBe(0);
    });
});

describe('callback: an unbound flow is refused before any code is spent', () => {
    const refusedWithoutExchange = async (q: Record<string, string>, cookieValue: string | undefined, slug: string | null) => {
        const { location, res } = await callback(q, cookieValue);
        expect(exchangeCalendarCode).not.toHaveBeenCalled();
        expect(connectCalendar).not.toHaveBeenCalled();
        expect(location?.origin).toBe(PUBLIC);
        expect(location?.pathname).toBe(slug ? `/t/${slug}/calendar` : '/tenants');
        expect(location?.searchParams.get('calendar')).toBe('flow_invalid');
        expect(res.cookies.get(CALENDAR_FLOW_COOKIE)?.value).toBe('');
    };

    it('absent cookie → the workspace picker, flow_invalid', async () => {
        await refusedWithoutExchange({ state: 'x', code: 'c' }, undefined, null);
    });

    it('a returned state that is not the flow\'s → flow_invalid, back to the signed workspace', async () => {
        const { cookie } = await connect('google-calendar');
        await refusedWithoutExchange({ state: 'somebody-elses-state', code: 'c' }, cookie.value, 'acme');
    });

    it('a cookie whose body was altered (e.g. a swapped verifier) fails the signature, and its slug is not trusted', async () => {
        const { authorizeUrl, cookie } = await connect('google-calendar');
        const [, mac] = cookie.value.split('.');
        const flow = flowBody(cookie.value);
        const swapped = Buffer.from(
            JSON.stringify({ ...flow, codeVerifier: 'A'.repeat(43), tenantSlug: 'victim' }),
        ).toString('base64url');
        await refusedWithoutExchange(
            { state: authorizeUrl.searchParams.get('state')!, code: 'c' },
            `${swapped}.${mac}`,
            null,
        );
    });

    it('an expired flow → flow_invalid', async () => {
        const { authorizeUrl, cookie } = await connect('google-calendar');
        const realNow = Date.now;
        Date.now = () => realNow() + 11 * 60 * 1000;
        try {
            await refusedWithoutExchange({ state: authorizeUrl.searchParams.get('state')!, code: 'c' }, cookie.value, 'acme');
        } finally {
            Date.now = realNow;
        }
    });

    it('a session other than the one that started the flow → flow_invalid, audited', async () => {
        const { authorizeUrl, cookie } = await connect('google-calendar');
        ctxUserId = 'u2';
        await refusedWithoutExchange({ state: authorizeUrl.searchParams.get('state')!, code: 'c' }, cookie.value, 'acme');
        expect(recordCalendarConnectFailure).toHaveBeenCalledWith(
            expect.objectContaining({ userId: 'u2' }),
            { provider: 'google-calendar', outcome: 'flow_invalid' },
        );
    });
});

describe('callback: every failure redirects to its outcome, never a JSON error', () => {
    async function bound(provider: Provider = 'google-calendar') {
        const { authorizeUrl, cookie } = await connect(provider);
        return { state: authorizeUrl.searchParams.get('state')!, cookie: cookie.value };
    }
    const expectOutcome = (location: URL | null, outcome: string) => {
        expect(location?.origin).toBe(PUBLIC);
        expect(location?.pathname).toBe('/t/acme/calendar');
        expect(location?.searchParams.get('calendar')).toBe(outcome);
    };

    it('declined at the provider → connect_declined', async () => {
        const f = await bound();
        const { location } = await callback({ state: f.state, error: 'access_denied', error_description: 'jane@x.test said no' }, f.cookie);
        expectOutcome(location, 'connect_declined');
        expect(exchangeCalendarCode).not.toHaveBeenCalled();
        expect(recordCalendarConnectFailure).toHaveBeenCalledWith(expect.anything(), {
            provider: 'google-calendar',
            outcome: 'connect_declined',
            providerErrorCode: 'access_denied',
        });
        // The description is never reflected or recorded.
        expect(location?.toString()).not.toContain('jane');
        expect(JSON.stringify(recordCalendarConnectFailure.mock.calls)).not.toContain('jane');
    });

    it('any other provider error → provider_error', async () => {
        const f = await bound('outlook-calendar');
        const { location } = await callback({ state: f.state, error: 'invalid_client' }, f.cookie);
        expectOutcome(location, 'provider_error');
    });

    it.each([
        // Design point 1: an admin consent removed in the Entra portal is seen
        // only here. Mapped from Entra's codes; unverified against a real
        // directory (docs/calendar-push-design.md).
        [{ error: 'consent_required' }, 'consent_required'],
        [{ error: 'invalid_client', error_description: 'AADSTS65001: The user or administrator has not consented. jane@x.test' }, 'consent_required'],
        [{ error: 'access_denied', error_description: 'AADSTS90094: The grant requires admin permission. Contoso' }, 'consent_required'],
        [{ error: 'access_denied', error_description: 'AADSTS65004: User declined to consent. jane@x.test' }, 'connect_declined'],
    ])('Outlook: %j → %s, from the codes only', async (q, outcome) => {
        const f = await bound('outlook-calendar');
        const { location } = await callback({ state: f.state, ...q }, f.cookie);
        expectOutcome(location, outcome);
        expect(exchangeCalendarCode).not.toHaveBeenCalled();
        expect(recordCalendarConnectFailure).toHaveBeenCalledWith(expect.anything(), {
            provider: 'outlook-calendar',
            outcome,
            providerErrorCode: q.error,
        });
        const recorded = JSON.stringify([recordCalendarConnectFailure.mock.calls, location?.toString()]);
        expect(recorded).not.toContain('jane');
        expect(recorded).not.toContain('Contoso');
    });

    it('Google: consent_required is not read as a Microsoft organisation consent', async () => {
        const f = await bound('google-calendar');
        const { location } = await callback({ state: f.state, error: 'consent_required' }, f.cookie);
        expectOutcome(location, 'provider_error');
    });

    it('no code and no error → provider_error', async () => {
        const f = await bound();
        const { location } = await callback({ state: f.state }, f.cookie);
        expectOutcome(location, 'provider_error');
    });

    it('admin consent withdrawn mid-flow → consent_withdrawn, no exchange', async () => {
        const f = await bound('outlook-calendar');
        getConsentStates.mockResolvedValueOnce([]);
        const { location } = await callback({ state: f.state, code: 'c' }, f.cookie);
        expectOutcome(location, 'consent_withdrawn');
        expect(exchangeCalendarCode).not.toHaveBeenCalled();
    });

    it('no refresh token → no_refresh_token, nothing saved', async () => {
        const f = await bound();
        exchangeCalendarCode.mockRejectedValueOnce(new CalendarNoRefreshTokenError());
        const { location } = await callback({ state: f.state, code: 'c' }, f.cookie);
        expectOutcome(location, 'no_refresh_token');
        expect(connectCalendar).not.toHaveBeenCalled();
    });

    it('a failed code exchange → connect_failed, and the code is not in what is recorded', async () => {
        const f = await bound();
        exchangeCalendarCode.mockRejectedValueOnce(new Error('Calendar code exchange failed: 400 the-secret-code'));
        const { location } = await callback({ state: f.state, code: 'the-secret-code' }, f.cookie);
        expectOutcome(location, 'connect_failed');
        expect(JSON.stringify(recordCalendarConnectFailure.mock.calls)).not.toContain('the-secret-code');
    });

    it('a calendar that could not be made, or a failed save → connect_failed', async () => {
        const f = await bound();
        connectCalendar.mockRejectedValueOnce(new Error('db down'));
        const { location } = await callback({ state: f.state, code: 'c' }, f.cookie);
        expectOutcome(location, 'connect_failed');
    });

    it('no tenant context (signed out, or no longer a member) → connect_failed', async () => {
        const f = await bound();
        getTenantCtx.mockRejectedValueOnce(new Error('unauthorized'));
        const { location } = await callback({ state: f.state, code: 'c' }, f.cookie);
        expectOutcome(location, 'connect_failed');
        expect(exchangeCalendarCode).not.toHaveBeenCalled();
    });

    it('a failure to write the audit row still redirects', async () => {
        const f = await bound();
        recordCalendarConnectFailure.mockRejectedValueOnce(new Error('audit down'));
        const { location } = await callback({ state: f.state, error: 'access_denied' }, f.cookie);
        expectOutcome(location, 'connect_declined');
    });

    it('Outlook: a removed organisation grant that surfaces at the CODE EXCHANGE (AADSTS65001) → consent_required, not connect_failed', async () => {
        // #5957: Entra may issue a code and refuse to exchange it. The
        // exchange's refusal is now read, codes only.
        const f = await bound('outlook-calendar');
        exchangeCalendarCode.mockRejectedValueOnce(
            new CalendarCodeExchangeError(400, { kind: 'CONSENT_REQUIRED', errorCode: 'invalid_grant', aadstsCode: 'AADSTS65001' }),
        );
        const { location } = await callback({ state: f.state, code: 'the-secret-code' }, f.cookie);
        expectOutcome(location, 'consent_required');
        expect(connectCalendar).not.toHaveBeenCalled();
        expect(recordCalendarConnectFailure).toHaveBeenCalledWith(expect.anything(), {
            provider: 'outlook-calendar',
            outcome: 'consent_required',
            providerErrorCode: 'invalid_grant',
        });
        expect(observed).toEqual([{ provider: 'entra', operation: 'entra.exchange_error', status: 400, code: 'AADSTS65001' }]);
    });

    it.each([
        [{ kind: 'OTHER', errorCode: 'invalid_grant', aadstsCode: 'AADSTS70008' }, 'AADSTS70008'],
        [{ kind: 'APP_NOT_IN_DIRECTORY', errorCode: 'invalid_client', aadstsCode: null }, 'invalid_client'],
        [null, null],
    ] as const)('Outlook: any other exchange refusal (%j) stays connect_failed, and is observed', async (reading, code) => {
        const f = await bound('outlook-calendar');
        exchangeCalendarCode.mockRejectedValueOnce(new CalendarCodeExchangeError(401, reading));
        const { location } = await callback({ state: f.state, code: 'c' }, f.cookie);
        expectOutcome(location, 'connect_failed');
        expect(observed).toEqual([{ provider: 'entra', operation: 'entra.exchange_error', status: 401, code }]);
    });

    it('Google: an exchange refusal is not read as Entra\'s, and writes no Entra observation', async () => {
        const f = await bound('google-calendar');
        exchangeCalendarCode.mockRejectedValueOnce(
            new CalendarCodeExchangeError(400, { kind: 'CONSENT_REQUIRED', errorCode: 'invalid_grant', aadstsCode: 'AADSTS65001' }),
        );
        const { location } = await callback({ state: f.state, code: 'c' }, f.cookie);
        expectOutcome(location, 'connect_failed');
        expect(observed).toEqual([]);
    });

    it.each([
        [{ error: 'consent_required' }, 'consent_required'],
        [{ error: 'access_denied', error_description: 'AADSTS65004: User declined to consent. jane@x.test' }, 'AADSTS65004'],
        [{ error: '<script>', error_description: 'jane@x.test' }, null],
    ])('Outlook: the redirect error %j is observed as entra.personal_consent_error, code %s', async (q, code) => {
        const f = await bound('outlook-calendar');
        await callback({ state: f.state, ...q }, f.cookie);
        expect(observed).toEqual([{ provider: 'entra', operation: 'entra.personal_consent_error', status: null, code }]);
    });

    it('an unbound flow writes no observation: a forged callback cannot add to the counts', async () => {
        await callback({ error: 'access_denied', error_description: 'AADSTS65004: x' });
        expect(observed).toEqual([]);
    });
});

describe("callback: connected for a module's feed", () => {
    async function startedForModule(provider: Provider = 'google-calendar') {
        const signIn = await startCalendarSignIn(currentCtx() as unknown as RequestContext, {
            provider,
            tenantSlug: 'acme',
            origin: PUBLIC,
            feed: 'PM_WORK_ITEMS',
        });
        const res = NextResponse.json({});
        signIn.bind(res);
        return { url: new URL(signIn.authorizeUrl), cookie: res.cookies.get(CALENDAR_FLOW_COOKIE)!.value };
    }

    it('goes out and comes back by the one address registered at the provider, to the page of the module', async () => {
        const f = await startedForModule();
        expect(f.url.searchParams.get('redirect_uri')).toBe(`${PUBLIC}${CALENDAR_CALLBACK_PATH}`);
        const { location } = await callback({ state: f.url.searchParams.get('state')!, code: 'c' }, f.cookie);
        expect(`${location?.pathname}${location?.search}`).toBe('/t/acme/pm/settings-of-mine?calendar=connected');
        expect(connectCalendar).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ feed: 'module' }));
        expect(feed.turnOn).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u1' }), 'google-calendar', 'conn-1');
    });

    it('the module is asked again: refused, the code is not spent and nothing is stored', async () => {
        const f = await startedForModule();
        feed.assertMayTurnOn.mockRejectedValueOnce(new ForbiddenError('Calendar sync is off for this workspace.'));
        const { location } = await callback({ state: f.url.searchParams.get('state')!, code: 'c' }, f.cookie);
        expect(`${location?.pathname}${location?.search}`).toBe('/t/acme/pm/settings-of-mine?calendar=feed_refused');
        expect(exchangeCalendarCode).not.toHaveBeenCalled();
        expect(connectCalendar).not.toHaveBeenCalled();
        expect(recordCalendarConnectFailure).toHaveBeenCalledWith(expect.anything(), { provider: 'google-calendar', outcome: 'feed_refused', providerErrorCode: undefined });
    });

    it("the organisation's consent is asked first, so what the person reads names the cause", async () => {
        const f = await startedForModule('outlook-calendar');
        getConsentStates.mockResolvedValueOnce([]);
        const { location } = await callback({ state: f.url.searchParams.get('state')!, code: 'c' }, f.cookie);
        expect(`${location?.pathname}${location?.search}`).toBe('/t/acme/pm/settings-of-mine?calendar=consent_withdrawn');
        expect(feed.assertMayTurnOn).not.toHaveBeenCalled();
    });

    it('a module that cannot be asked fails as every other failure does: back on its page, never an error of the API', async () => {
        const f = await startedForModule();
        feed.assertMayTurnOn.mockRejectedValueOnce(new Error('db down'));
        const { location } = await callback({ state: f.url.searchParams.get('state')!, code: 'c' }, f.cookie);
        expect(`${location?.pathname}${location?.search}`).toBe('/t/acme/pm/settings-of-mine?calendar=connect_failed');
        expect(exchangeCalendarCode).not.toHaveBeenCalled();
    });

    it('an answer for another state goes back to that page too', async () => {
        const f = await startedForModule();
        const { location } = await callback({ state: 'somebody-elses-state', code: 'c' }, f.cookie);
        expect(`${location?.pathname}${location?.search}`).toBe('/t/acme/pm/settings-of-mine?calendar=flow_invalid');
        expect(feed.turnOn).not.toHaveBeenCalled();
    });
});
