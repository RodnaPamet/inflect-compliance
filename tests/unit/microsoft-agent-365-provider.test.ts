/**
 * The `microsoft-agent-365` provider's Test, over a faux transport (Step 1 of
 * docs/microsoft-agent-365-integration-design.md).
 *
 * The transport is `safeFetch`, replaced by a jest mock that answers as Entra's
 * token endpoint would. Everything above it — the GUID rule, the request, the
 * byte cap, the claim read, the classification and the operator's sentence —
 * is the real code.
 *
 * What it holds:
 *   - a blueprint whose token names the configured tenant and application and
 *     carries AgentIdentity.CreateAsManager is valid, and the request is ONE
 *     client-credentials POST to login.microsoftonline.com for Graph;
 *   - a token without that role, for another tenant or application, or whose
 *     claims cannot be read, is invalid, each with its own sentence;
 *   - Entra's refusals (unknown tenant, unknown app, bad or expired secret,
 *     throttling, outage) are classified from codes alone, never quoted;
 *   - a tenant id that is not a GUID is refused before any request;
 *   - every Test emits the outcome metric, and the provider is registered.
 */
const mockSafeFetch = jest.fn<Promise<Response>, [string, RequestInit | undefined]>();
jest.mock('@/app-layer/automation/webhook-safety', () => ({
    ...jest.requireActual('@/app-layer/automation/webhook-safety'),
    safeFetch: (url: string, init?: RequestInit) => mockSafeFetch(url, init),
}));

const mockRecordOutcome = jest.fn();
jest.mock('@/lib/observability/integration-metrics', () => ({
    ...jest.requireActual('@/lib/observability/integration-metrics'),
    recordMicrosoftAgent365Validation: (attrs: { outcome: string }) => mockRecordOutcome(attrs),
}));

import {
    MicrosoftAgent365Provider,
    MICROSOFT_AGENT_365_PROVIDER_ID,
    readIssuedTokenClaims,
} from '@/app-layer/integrations/providers/microsoft-agent-365';
import { SsrfBlockedError } from '@/app-layer/automation/webhook-safety';
import { validateProviderConfig } from '@/app-layer/integrations/config-schema';

const TENANT = '11111111-2222-4333-8444-555555555555';
const APP = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const SECRET = 'unit-fixture-secret'; // pragma: allowlist secret — a fixture
const config = (over: Record<string, unknown> = {}) => ({ tenantId: TENANT, clientId: APP, ...over });
const secrets = { clientSecret: SECRET };

function jwt(claims: Record<string, unknown>): string {
    const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    return `${enc({ alg: 'RS256', typ: 'JWT' })}.${enc(claims)}.c2lnbmF0dXJl`;
}
function answer(status: number, body: unknown): Response {
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
    });
}
const tokenAnswer = (claims: Record<string, unknown>) =>
    answer(200, { token_type: 'Bearer', expires_in: 3599, access_token: jwt(claims) });
const goodClaims = { tid: TENANT, appid: APP, roles: ['AgentIdentity.CreateAsManager'] };
const entraError = (status: number, error: string, codes: number[]) =>
    answer(status, { error, error_description: 'AADSTS fixture text that must not be shown', error_codes: codes });

const provider = new MicrosoftAgent365Provider();

beforeEach(() => {
    mockSafeFetch.mockReset();
    mockRecordOutcome.mockReset();
});

describe('MicrosoftAgent365Provider — a working blueprint', () => {
    it('is valid when the token names this tenant and app and holds CreateAsManager', async () => {
        mockSafeFetch.mockResolvedValue(tokenAnswer(goodClaims));
        expect(await provider.validateConnection(config(), secrets)).toEqual({ valid: true });
        expect(mockRecordOutcome).toHaveBeenCalledWith({ outcome: 'valid' });
    });

    it('sends ONE client-credentials token request to the fixed host, for Graph', async () => {
        mockSafeFetch.mockResolvedValue(tokenAnswer(goodClaims));
        await provider.validateConnection(config(), secrets);
        expect(mockSafeFetch).toHaveBeenCalledTimes(1);
        const [url, init] = mockSafeFetch.mock.calls[0];
        expect(url).toBe(`https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`);
        expect(init?.method).toBe('POST');
        const form = new URLSearchParams(String(init?.body));
        expect(Object.fromEntries(form)).toEqual({
            grant_type: 'client_credentials',
            client_id: APP,
            client_secret: SECRET,
            scope: 'https://graph.microsoft.com/.default',
        });
    });

    it('accepts a v2 token naming the app in azp, and ids in another letter case', async () => {
        mockSafeFetch.mockResolvedValue(tokenAnswer({
            tid: TENANT.toUpperCase(), azp: APP.toUpperCase(), roles: ['User.Read.All', 'AgentIdentity.CreateAsManager'],
        }));
        expect(await provider.validateConnection(config(), secrets)).toEqual({ valid: true });
    });
});

describe('MicrosoftAgent365Provider — what the token says', () => {
    it('refuses an app without AgentIdentity.CreateAsManager, naming the permission', async () => {
        mockSafeFetch.mockResolvedValue(tokenAnswer({ tid: TENANT, appid: APP, roles: ['User.Read.All'] }));
        const r = await provider.validateConnection(config(), secrets);
        expect(r.valid).toBe(false);
        expect(r.error).toContain('AgentIdentity.CreateAsManager');
        expect(mockRecordOutcome).toHaveBeenCalledWith({ outcome: 'not_a_manager' });
    });

    it('reads an absent roles claim as no permission, not as an unreadable token', async () => {
        mockSafeFetch.mockResolvedValue(tokenAnswer({ tid: TENANT, appid: APP }));
        await provider.validateConnection(config(), secrets);
        expect(mockRecordOutcome).toHaveBeenCalledWith({ outcome: 'not_a_manager' });
    });

    it('refuses a token for another tenant or another application', async () => {
        mockSafeFetch.mockResolvedValueOnce(tokenAnswer({ ...goodClaims, tid: '99999999-2222-4333-8444-555555555555' }));
        expect((await provider.validateConnection(config(), secrets)).valid).toBe(false);
        expect(mockRecordOutcome).toHaveBeenLastCalledWith({ outcome: 'wrong_tenant' });

        mockSafeFetch.mockResolvedValueOnce(tokenAnswer({ ...goodClaims, appid: '99999999-bbbb-4ccc-8ddd-eeeeeeeeeeee' }));
        expect((await provider.validateConnection(config(), secrets)).valid).toBe(false);
        expect(mockRecordOutcome).toHaveBeenLastCalledWith({ outcome: 'wrong_app' });
    });

    it('refuses a token whose claims cannot be read: unconfirmed is not valid', async () => {
        mockSafeFetch.mockResolvedValue(answer(200, { access_token: 'opaque-not-a-jwt' })); // pragma: allowlist secret — a fixture token, not a JWT
        expect((await provider.validateConnection(config(), secrets)).valid).toBe(false);
        expect(mockRecordOutcome).toHaveBeenCalledWith({ outcome: 'permission_unconfirmed' });
    });

    it('refuses a 200 that carries no token', async () => {
        mockSafeFetch.mockResolvedValue(answer(200, { hello: 'world' }));
        await provider.validateConnection(config(), secrets);
        expect(mockRecordOutcome).toHaveBeenCalledWith({ outcome: 'unexpected_response' });
    });
});

describe('MicrosoftAgent365Provider — Entra refusals, classified and never quoted', () => {
    const cases: Array<[string, Response, string]> = [
        ['unknown tenant', entraError(400, 'invalid_request', [90002]), 'tenant_not_found'],
        ['unknown app', entraError(400, 'unauthorized_client', [700016]), 'app_not_found'],
        ['bad secret', entraError(401, 'invalid_client', [7000215]), 'secret_invalid'],
        ['expired secret', entraError(401, 'invalid_client', [7000222]), 'secret_expired'],
        ['invalid_client with no code', entraError(400, 'invalid_client', []), 'secret_invalid'],
        ['throttled', answer(429, {}), 'rate_limited'],
        ['outage', answer(503, 'down'), 'unreachable'],
        ['something else', entraError(400, 'invalid_scope', [70011]), 'unexpected_response'],
    ];
    it.each(cases)('%s', async (_name, res, outcome) => {
        mockSafeFetch.mockResolvedValue(res);
        const r = await provider.validateConnection(config(), secrets);
        expect(r.valid).toBe(false);
        expect(r.error).not.toContain('AADSTS');
        expect(mockRecordOutcome).toHaveBeenCalledWith({ outcome });
    });

    it('reports a refused destination as unreachable, not as a bad credential', async () => {
        mockSafeFetch.mockRejectedValue(new SsrfBlockedError('blocked'));
        await provider.validateConnection(config(), secrets);
        expect(mockRecordOutcome).toHaveBeenCalledWith({ outcome: 'unreachable' });
    });
});

describe('MicrosoftAgent365Provider — the configuration', () => {
    it('asks for all three values before any request', async () => {
        await provider.validateConnection({ tenantId: TENANT }, secrets);
        await provider.validateConnection(config(), {});
        expect(mockSafeFetch).not.toHaveBeenCalled();
        expect(mockRecordOutcome).toHaveBeenCalledWith({ outcome: 'config_incomplete' });
    });

    it('refuses a tenant id that is not a GUID before any request — it would reach the URL path', async () => {
        await provider.validateConnection(config({ tenantId: '../evil' }), secrets);
        await provider.validateConnection(config({ tenantId: 'contoso.onmicrosoft.com' }), secrets);
        await provider.validateConnection(config({ clientId: 'not-a-guid' }), secrets);
        expect(mockSafeFetch).not.toHaveBeenCalled();
        expect(mockRecordOutcome).toHaveBeenCalledWith({ outcome: 'config_refused' });
    });

    it('holds the GUID shape at save too, and refuses an undeclared field', () => {
        expect(() => validateProviderConfig('microsoft-agent-365', config())).not.toThrow();
        expect(() => validateProviderConfig('microsoft-agent-365', config({ tenantId: '../x' }))).toThrow();
        expect(() => validateProviderConfig('microsoft-agent-365', config({ apiHost: 'evil.example' }))).toThrow();
    });

    it('holds the Work IQ sign-in app to a GUID and the scope to one api:// scope, at save and at Test (Step 5a)', async () => {
        expect(() =>
            validateProviderConfig('microsoft-agent-365', config({ workIqClientId: APP, workIqUserScope: `api://${APP}/access_agent` })),
        ).not.toThrow();
        expect(() => validateProviderConfig('microsoft-agent-365', config({ workIqClientId: '' }))).not.toThrow();
        expect(() => validateProviderConfig('microsoft-agent-365', config({ workIqClientId: 'contoso-app' }))).toThrow();
        expect(() =>
            validateProviderConfig('microsoft-agent-365', config({ workIqUserScope: `api://${APP}/access_agent offline_access` })),
        ).toThrow();
        await provider.validateConnection(config({ workIqClientId: 'not-a-guid' }), secrets);
        await provider.validateConnection(config({ workIqUserScope: 'https://graph.microsoft.com/.default' }), secrets);
        expect(mockSafeFetch).not.toHaveBeenCalled();
        expect(mockRecordOutcome).toHaveBeenCalledWith({ outcome: 'config_refused' });
    });

    it('declares the secret as a secret, never as config', () => {
        expect(provider.configSchema.secretFields.map((f) => f.key)).toEqual(['clientSecret', 'workIqClientSecret']);
        expect(provider.configSchema.configFields.map((f) => f.key)).toEqual([
            'tenantId',
            'clientId',
            'workIqClientId',
            'workIqUserScope',
        ]);
    });

    it('is registered', async () => {
        const { registry } = await import('@/app-layer/integrations/registry');
        await import('@/app-layer/integrations/bootstrap');
        expect(registry.getProvider(MICROSOFT_AGENT_365_PROVIDER_ID)).toBeDefined();
    });
});

describe('readIssuedTokenClaims', () => {
    it('reads tid, appid/azp and roles, and nothing from a non-JWT', () => {
        expect(readIssuedTokenClaims(jwt(goodClaims))).toEqual({
            tenantId: TENANT, appId: APP, roles: ['AgentIdentity.CreateAsManager'],
        });
        expect(readIssuedTokenClaims('a.b')).toBeNull();
        expect(readIssuedTokenClaims('a.!!!.c')).toBeNull();
    });
});
