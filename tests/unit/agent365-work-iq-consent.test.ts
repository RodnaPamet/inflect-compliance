/**
 * The member's sign-in for Work IQ (Agent 365 Step 5a), over a faux
 * `safeFetch` and the real flow sealing.
 *
 * What it holds:
 *
 *   FLOW      the round trip is bound to its browser: a cookie that is absent,
 *             forged, expired or names another state is refused, and the
 *             verifier is read from the cookie only.
 *   SCOPE     the authorize URL asks for the blueprint's scope and nothing
 *             else: no `offline_access`, so Entra issues no refresh token.
 *   TOKEN     only a person's delegated token issued for the blueprint, in the
 *             blueprint's tenant, is accepted; its life is capped at two hours.
 *   SILENCE   Entra's own text is never returned: every failure is our code.
 */
const mockSafeFetch = jest.fn<Promise<Response>, [string, RequestInit | undefined]>();
jest.mock('@/app-layer/automation/webhook-safety', () => ({
    ...jest.requireActual('@/app-layer/automation/webhook-safety'),
    safeFetch: (url: string, init?: RequestInit) => mockSafeFetch(url, init),
}));

import { NextRequest, NextResponse } from 'next/server';

import {
    WORK_IQ_CALLBACK_PATH,
    WORK_IQ_FLOW_COOKIE,
    clearWorkIqOAuthFlow,
    prepareWorkIqOAuthFlow,
    readWorkIqOAuthFlow,
    workIqPkceChallengeFor,
} from '@/app-layer/integrations/providers/microsoft-agent-365/work-iq-flow';
import {
    audiencesForScope,
    buildWorkIqAuthorizeUrl,
    defaultWorkIqUserScope,
    exchangeWorkIqCode,
    workIqUserScopeOf,
} from '@/app-layer/integrations/providers/microsoft-agent-365/work-iq-consent';

const TID = '11111111-2222-4333-8444-555555555555';
const CLIENT = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const BLUEPRINT = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
const OID = '0f0f0f0f-1111-4222-8333-444444444444';
const SCOPE = defaultWorkIqUserScope(BLUEPRINT);
const NOW = 1_800_000_000_000;

function cookieFrom(res: NextResponse): string {
    const c = res.cookies.get(WORK_IQ_FLOW_COOKIE);
    if (!c) throw new Error('no cookie');
    return c.value;
}

function requestWith(value: string | null): NextRequest {
    const req = new NextRequest(`https://app.example${WORK_IQ_CALLBACK_PATH}`);
    if (value !== null) req.cookies.set(WORK_IQ_FLOW_COOKIE, value);
    return req;
}

function jwt(claims: Record<string, unknown>): string {
    const b = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    return `${b({ alg: 'RS256', typ: 'JWT' })}.${b(claims)}.sig`;
}

const goodClaims = () => ({
    aud: BLUEPRINT,
    tid: TID,
    oid: OID.toUpperCase(),
    scp: 'access_agent',
    exp: NOW / 1000 + 3600,
});

const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const exchange = (over: Partial<Parameters<typeof exchangeWorkIqCode>[0]> = {}) =>
    exchangeWorkIqCode({
        entraTenantId: TID,
        clientId: CLIENT,
        clientSecret: 's3cret',
        code: 'the-code',
        redirectUri: `https://app.example${WORK_IQ_CALLBACK_PATH}`,
        codeVerifier: 'v'.repeat(43),
        scope: SCOPE,
        now: () => NOW,
        ...over,
    });

beforeEach(() => mockSafeFetch.mockReset());

describe('the flow cookie', () => {
    function started(agentId: string | null = 'agent_1') {
        const flow = prepareWorkIqOAuthFlow({ tenantSlug: 'acme', userId: 'u1', agentId }, () => NOW);
        const res = NextResponse.json({});
        flow.bind(res);
        return { flow, value: cookieFrom(res), res };
    }

    it('binds to the callback path only, HttpOnly, and reads back the flow it sealed', () => {
        const { flow, value, res } = started();
        const cookie = res.cookies.get(WORK_IQ_FLOW_COOKIE)!;
        expect(cookie.httpOnly).toBe(true);
        expect(cookie.path).toBe(WORK_IQ_CALLBACK_PATH);
        const read = readWorkIqOAuthFlow(requestWith(value), flow.state, () => NOW);
        expect(read.ok).toBe(true);
        if (!read.ok) return;
        expect(read.flow).toMatchObject({ tenantSlug: 'acme', userId: 'u1', agentId: 'agent_1' });
        expect(workIqPkceChallengeFor(read.flow.codeVerifier)).toBe(flow.codeChallenge);
    });

    it('refuses an absent, forged, expired or other-state cookie', () => {
        const { flow, value } = started();
        expect(readWorkIqOAuthFlow(requestWith(null), flow.state, () => NOW)).toMatchObject({ ok: false, reason: 'ABSENT' });

        const [body, mac] = value.split('.');
        const tampered = Buffer.from(
            JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), userId: 'u2' }),
        ).toString('base64url');
        expect(readWorkIqOAuthFlow(requestWith(`${tampered}.${mac}`), flow.state, () => NOW)).toMatchObject({
            ok: false,
            reason: 'FORGED',
            tenantSlug: null,
        });

        expect(readWorkIqOAuthFlow(requestWith(value), flow.state, () => NOW + 11 * 60 * 1000)).toMatchObject({
            ok: false,
            reason: 'EXPIRED',
            tenantSlug: 'acme',
        });
        expect(readWorkIqOAuthFlow(requestWith(value), 'another-state', () => NOW)).toMatchObject({
            ok: false,
            reason: 'STATE_MISMATCH',
        });
        expect(readWorkIqOAuthFlow(requestWith(value), null, () => NOW)).toMatchObject({ ok: false, reason: 'STATE_MISMATCH' });
    });

    it('drops an agent id that is not an id, and refuses a slug that is not a slug', () => {
        const { flow, value } = started('../admin');
        const read = readWorkIqOAuthFlow(requestWith(value), flow.state, () => NOW);
        expect(read.ok && read.flow.agentId).toBeNull();
        expect(() => prepareWorkIqOAuthFlow({ tenantSlug: '../x', userId: 'u1' })).toThrow();
    });

    it('spends the cookie', () => {
        const res = NextResponse.redirect('https://app.example/');
        clearWorkIqOAuthFlow(res);
        const cookie = res.cookies.get(WORK_IQ_FLOW_COOKIE)!;
        expect(cookie.value).toBe('');
        expect(cookie.maxAge).toBe(0);
    });
});

describe('the scope', () => {
    it('defaults to the blueprint access_agent scope and accepts a configured one of the right shape', () => {
        expect(workIqUserScopeOf({}, BLUEPRINT)).toBe(`api://${BLUEPRINT}/access_agent`);
        expect(workIqUserScopeOf({ workIqUserScope: `api://${BLUEPRINT}/custom` }, BLUEPRINT)).toBe(
            `api://${BLUEPRINT}/custom`,
        );
        expect(workIqUserScopeOf({ workIqUserScope: 'https://evil/x offline_access' }, BLUEPRINT)).toBeNull();
        expect(workIqUserScopeOf({}, 'not-a-guid')).toBeNull();
    });

    it('accepts the GUID resource with and without its api:// prefix', () => {
        expect([...audiencesForScope(SCOPE)].sort()).toEqual([`api://${BLUEPRINT}`, BLUEPRINT].sort());
        expect([...audiencesForScope('api://contoso.example/access')]).toEqual(['api://contoso.example']);
    });

    it('asks for the scope alone, with PKCE S256 and no offline_access', () => {
        const url = new URL(
            buildWorkIqAuthorizeUrl({
                entraTenantId: TID,
                clientId: CLIENT,
                redirectUri: 'https://app.example/cb',
                scope: SCOPE,
                state: 'st',
                codeChallenge: 'ch',
            }),
        );
        expect(url.origin).toBe('https://login.microsoftonline.com');
        expect(url.pathname).toBe(`/${TID}/oauth2/v2.0/authorize`);
        expect(url.searchParams.get('scope')).toBe(SCOPE);
        expect(url.toString()).not.toMatch(/offline_access/);
        expect(url.searchParams.get('code_challenge_method')).toBe('S256');
        expect(url.searchParams.get('prompt')).toBe('select_account');
    });

    it('never builds a URL from a tenant or client that is not a GUID', () => {
        expect(() =>
            buildWorkIqAuthorizeUrl({
                entraTenantId: 'evil.example',
                clientId: CLIENT,
                redirectUri: 'x',
                scope: SCOPE,
                state: 's',
                codeChallenge: 'c',
            }),
        ).toThrow();
    });
});

describe('the code exchange', () => {
    it('keeps a delegated token for the blueprint, lower-casing the object id, and sends the verifier', async () => {
        mockSafeFetch.mockResolvedValue(
            json(200, { access_token: jwt(goodClaims()), expires_in: 3599, refresh_token: 'NEVER' }),
        );
        const result = await exchange();
        expect(result).toEqual({
            ok: true,
            accessToken: jwt(goodClaims()),
            expiresAt: new Date(NOW + 3599 * 1000),
            objectId: OID.toLowerCase(),
        });
        expect(JSON.stringify(result)).not.toMatch(/NEVER/);
        const [url, init] = mockSafeFetch.mock.calls[0];
        expect(url).toBe(`https://login.microsoftonline.com/${TID}/oauth2/v2.0/token`);
        const sent = new URLSearchParams(String(init?.body));
        expect(sent.get('code_verifier')).toBe('v'.repeat(43));
        expect(sent.get('scope')).toBe(SCOPE);
        expect(sent.get('grant_type')).toBe('authorization_code');
    });

    it('caps the life at two hours whatever Entra says', async () => {
        mockSafeFetch.mockResolvedValue(
            json(200, { access_token: jwt({ ...goodClaims(), exp: NOW / 1000 + 86_400 }), expires_in: 86_400 }),
        );
        const result = await exchange();
        expect(result.ok && result.expiresAt.getTime()).toBe(NOW + 2 * 60 * 60 * 1000);
    });

    it.each([
        ['another tenant', { tid: '99999999-2222-4333-8444-555555555555' }, 'WRONG_TENANT'],
        ['another audience', { aud: 'https://graph.microsoft.com' }, 'NOT_FOR_THE_BLUEPRINT'],
        ['an app token', { idtyp: 'app' }, 'NOT_DELEGATED'],
        ['no delegated scope', { scp: undefined }, 'NOT_DELEGATED'],
        ['no object id', { oid: undefined }, 'NOT_DELEGATED'],
        ['an expired token', { exp: NOW / 1000 - 10 }, 'UNREADABLE'],
    ])('refuses %s', async (_label, override, refusal) => {
        mockSafeFetch.mockResolvedValue(json(200, { access_token: jwt({ ...goodClaims(), ...override }), expires_in: 3600 }));
        expect(await exchange()).toEqual({ ok: false, refusal });
    });

    it('maps Entra failures to our codes and never returns its text', async () => {
        mockSafeFetch.mockResolvedValueOnce(
            json(400, { error: 'invalid_grant', error_description: 'AADSTS65001 secret text', error_codes: [65001] }),
        );
        const consent = await exchange();
        expect(consent).toEqual({ ok: false, refusal: 'CONSENT_REQUIRED' });
        expect(JSON.stringify(consent)).not.toMatch(/secret text/);

        mockSafeFetch.mockResolvedValueOnce(json(400, { error: 'invalid_grant', error_codes: [70008] }));
        expect(await exchange()).toEqual({ ok: false, refusal: 'EXCHANGE_REFUSED' });
        mockSafeFetch.mockResolvedValueOnce(json(503, {}));
        expect(await exchange()).toEqual({ ok: false, refusal: 'UNREACHABLE' });
        mockSafeFetch.mockRejectedValueOnce(new Error('reset'));
        expect(await exchange()).toEqual({ ok: false, refusal: 'UNREACHABLE' });
        mockSafeFetch.mockResolvedValueOnce(json(200, { access_token: 'not-a-jwt' }));
        expect(await exchange()).toEqual({ ok: false, refusal: 'UNREADABLE' });
    });

    it('never calls out for a tenant or client that is not a GUID', async () => {
        expect(await exchange({ entraTenantId: 'evil.example' })).toEqual({ ok: false, refusal: 'EXCHANGE_REFUSED' });
        expect(mockSafeFetch).not.toHaveBeenCalled();
    });
});
