/**
 * The Bot Framework token on a delivered message (Agent 365 Step 6b), over a
 * mocked `safeFetch` serving Microsoft's OpenID document and key set.
 *
 * Held here: every rule Microsoft documents for a Connector token, each one a
 * refusal of its own (issuer, RS256, a known key, time with five minutes of
 * skew, the serviceUrl claim, endorsements); the audience is either of the
 * identity's two ids and nothing else (owner decision 2026-12-13); the key set
 * is read only from Microsoft's host, even when the document names another.
 */
const mockSafeFetch = jest.fn<Promise<Response>, [string, RequestInit | undefined]>();
jest.mock('@/app-layer/automation/webhook-safety', () => ({
    safeFetch: (url: string, init?: RequestInit) => mockSafeFetch(url, init),
}));

import { exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWK } from 'jose';

import {
    BOT_FRAMEWORK_ISSUER,
    BOT_FRAMEWORK_OPENID_CONFIG_URL,
    bearerTokenOf,
    resetBotFrameworkKeyCacheForTests,
    sameServiceUrl,
    verifyBotFrameworkToken,
} from '@/app-layer/integrations/providers/microsoft-agent-365/bot-framework-token';

const BLUEPRINT = '33333333-2222-4333-8444-555555555555';
const IDENTITY = '22222222-2222-4333-8444-555555555555';
const OTHER = '99999999-2222-4333-8444-555555555555';
const SERVICE_URL = 'https://smba.trafficmanager.net/amer/';
const KEYS_URL = 'https://login.botframework.com/v1/.well-known/keys';

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

let privateKey: CryptoKey;
let publicJwk: JWK;

beforeAll(async () => {
    const pair = await generateKeyPair('RS256', { extractable: true });
    privateKey = pair.privateKey;
    publicJwk = await exportJWK(pair.publicKey);
});

function serveKeys(keys: JWK[], jwksUri = KEYS_URL) {
    mockSafeFetch.mockImplementation(async (url) => {
        if (url === BOT_FRAMEWORK_OPENID_CONFIG_URL) return json({ jwks_uri: jwksUri, id_token_signing_alg_values_supported: ['RS256'] });
        if (url === jwksUri) return json({ keys });
        return new Response('not found', { status: 404 });
    });
}

async function token(claims: Record<string, unknown>, opts: { kid?: string; exp?: number | string; iat?: number } = {}): Promise<string> {
    const jwt = new SignJWT({ serviceUrl: SERVICE_URL, ...claims })
        .setProtectedHeader({ alg: 'RS256', kid: opts.kid ?? 'key-1' })
        .setIssuer(typeof claims.iss === 'string' ? claims.iss : BOT_FRAMEWORK_ISSUER)
        .setAudience(typeof claims.aud === 'string' ? claims.aud : IDENTITY)
        .setIssuedAt(opts.iat)
        .setExpirationTime(opts.exp ?? '10m');
    return jwt.sign(privateKey);
}

const verify = (authorization: string | null, extra: Partial<Parameters<typeof verifyBotFrameworkToken>[0]> = {}) =>
    verifyBotFrameworkToken({
        authorization,
        activityServiceUrl: SERVICE_URL,
        activityChannelId: 'agents',
        acceptedAudiences: [BLUEPRINT, IDENTITY],
        ...extra,
    });

beforeEach(() => {
    mockSafeFetch.mockReset();
    resetBotFrameworkKeyCacheForTests();
    serveKeys([{ ...publicJwk, kid: 'key-1', alg: 'RS256' }]);
});

describe('verifyBotFrameworkToken', () => {
    it('accepts a token for the identity, and one for its blueprint', async () => {
        const forIdentity = await verify(`Bearer ${await token({ aud: IDENTITY })}`);
        expect(forIdentity).toMatchObject({ ok: true, audience: IDENTITY });
        const forBlueprint = await verify(`Bearer ${await token({ aud: BLUEPRINT })}`);
        expect(forBlueprint).toMatchObject({ ok: true, audience: BLUEPRINT });
    });

    it('reads the key set from the fixed document, once, through safeFetch', async () => {
        await verify(`Bearer ${await token({})}`);
        await verify(`Bearer ${await token({})}`);
        expect(mockSafeFetch.mock.calls.map(([url]) => url)).toEqual([BOT_FRAMEWORK_OPENID_CONFIG_URL, KEYS_URL]);
    });

    it('refuses an audience that is neither of the identity\'s ids, or a list naming others', async () => {
        expect(await verify(`Bearer ${await token({ aud: OTHER })}`)).toEqual({ ok: false, refusal: 'AUDIENCE_NOT_OURS' });
        const both = await new SignJWT({ serviceUrl: SERVICE_URL })
            .setProtectedHeader({ alg: 'RS256', kid: 'key-1' })
            .setIssuer(BOT_FRAMEWORK_ISSUER)
            .setAudience([IDENTITY, OTHER])
            .setExpirationTime('10m')
            .sign(privateKey);
        expect(await verify(`Bearer ${both}`)).toEqual({ ok: false, refusal: 'AUDIENCE_NOT_OURS' });
        expect(await verify(`Bearer ${await token({})}`, { acceptedAudiences: [] })).toEqual({ ok: false, refusal: 'AUDIENCE_NOT_OURS' });
    });

    it('refuses another issuer', async () => {
        expect(await verify(`Bearer ${await token({ iss: 'https://sts.windows.net/x/' })}`)).toEqual({ ok: false, refusal: 'TOKEN_INVALID' });
    });

    it('refuses an expired token, and allows five minutes of skew', async () => {
        const now = Math.floor(Date.now() / 1000);
        expect(await verify(`Bearer ${await token({}, { exp: now - 10 * 60, iat: now - 20 * 60 })}`)).toEqual({
            ok: false,
            refusal: 'TOKEN_INVALID',
        });
        expect(await verify(`Bearer ${await token({}, { exp: now - 2 * 60, iat: now - 20 * 60 })}`)).toMatchObject({ ok: true });
    });

    it('refuses a token whose serviceUrl claim is not the activity\'s, or that names none', async () => {
        expect(await verify(`Bearer ${await token({ serviceUrl: 'https://attacker.example/' })}`)).toEqual({
            ok: false,
            refusal: 'SERVICE_URL_MISMATCH',
        });
        expect(await verify(`Bearer ${await token({ serviceUrl: undefined })}`)).toEqual({ ok: false, refusal: 'SERVICE_URL_MISMATCH' });
    });

    it('refuses a token signed by a key the set does not hold', async () => {
        expect(await verify(`Bearer ${await token({}, { kid: 'unknown' })}`)).toEqual({ ok: false, refusal: 'UNKNOWN_SIGNING_KEY' });
    });

    it('refuses a token signed by another key under a known key id', async () => {
        const other = await generateKeyPair('RS256');
        const forged = await new SignJWT({ serviceUrl: SERVICE_URL })
            .setProtectedHeader({ alg: 'RS256', kid: 'key-1' })
            .setIssuer(BOT_FRAMEWORK_ISSUER)
            .setAudience(IDENTITY)
            .setExpirationTime('10m')
            .sign(other.privateKey);
        expect(await verify(`Bearer ${forged}`)).toEqual({ ok: false, refusal: 'TOKEN_INVALID' });
    });

    it('refuses a channel the signing key does not endorse, and accepts one it does', async () => {
        serveKeys([{ ...publicJwk, kid: 'key-1', endorsements: ['msteams'] } as JWK]);
        expect(await verify(`Bearer ${await token({})}`)).toEqual({ ok: false, refusal: 'CHANNEL_NOT_ENDORSED' });
        resetBotFrameworkKeyCacheForTests();
        expect(await verify(`Bearer ${await token({})}`, { activityChannelId: 'msteams' })).toMatchObject({ ok: true });
    });

    it('refuses a non-RS256 header without reading any key', async () => {
        const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
        const hs = `${enc({ alg: 'HS256', kid: 'key-1' })}.${enc({ aud: IDENTITY })}.sig`;
        expect(await verify(`Bearer ${hs}`)).toEqual({ ok: false, refusal: 'TOKEN_INVALID' });
        expect(mockSafeFetch).not.toHaveBeenCalled();
    });

    it('refuses no bearer token', async () => {
        expect(await verify(null)).toEqual({ ok: false, refusal: 'NO_BEARER_TOKEN' });
        expect(await verify('Basic abc')).toEqual({ ok: false, refusal: 'NO_BEARER_TOKEN' });
    });

    it('never reads a key set from a host other than Microsoft\'s', async () => {
        serveKeys([{ ...publicJwk, kid: 'key-1' }], 'https://attacker.example/keys');
        expect(await verify(`Bearer ${await token({})}`)).toEqual({ ok: false, refusal: 'KEYS_UNAVAILABLE' });
        expect(mockSafeFetch.mock.calls.map(([url]) => url)).toEqual([BOT_FRAMEWORK_OPENID_CONFIG_URL]);
    });
});

describe('the helpers', () => {
    it('bearerTokenOf reads a compact JWT and nothing else', () => {
        expect(bearerTokenOf('Bearer a.b.c')).toBe('a.b.c');
        expect(bearerTokenOf('Bearer a.b')).toBeNull();
        expect(bearerTokenOf('bearer a.b.c')).toBeNull();
        expect(bearerTokenOf(null)).toBeNull();
    });

    it('sameServiceUrl forgives a trailing slash and nothing more', () => {
        expect(sameServiceUrl('https://smba.trafficmanager.net/amer/', 'https://smba.trafficmanager.net/amer')).toBe(true);
        expect(sameServiceUrl('https://smba.trafficmanager.net/amer/', 'https://smba.trafficmanager.net/emea/')).toBe(false);
    });
});
