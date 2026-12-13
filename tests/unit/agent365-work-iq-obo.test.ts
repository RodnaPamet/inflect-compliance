/**
 * The agent on-behalf-of exchange for Work IQ (Agent 365 Step 5b1), over a
 * mocked `safeFetch`.
 *
 * Held here: the two hops send exactly the documented form fields, to the
 * fixed host; the member's sign-in token is the on-behalf-of assertion and the
 * agent identity the client; the issued token is refused unless it is
 * delegated, for Work IQ, for THIS member, issued to THIS agent and in THIS
 * tenant; Entra's refusals, rate limits and outages are told apart; and a
 * malformed input sends nothing.
 */
const mockSafeFetch = jest.fn<Promise<Response>, [string, RequestInit | undefined]>();
jest.mock('@/app-layer/automation/webhook-safety', () => ({
    safeFetch: (url: string, init?: RequestInit) => mockSafeFetch(url, init),
}));

import {
    WORK_IQ_APP_ID,
    WORK_IQ_RESOURCE,
    requestWorkIqOboToken,
} from '@/app-layer/integrations/providers/microsoft-agent-365/work-iq-obo';

const TENANT = '11111111-2222-4333-8444-555555555555';
const BLUEPRINT = '33333333-2222-4333-8444-555555555555';
const AGENT = '22222222-2222-4333-8444-555555555555';
const MEMBER = '44444444-2222-4333-8444-555555555555';
const MEMBER_TOKEN = 'member.sign-in.token';

const json = (status: number, body: unknown): Response =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const jwt = (claims: Record<string, unknown>): string => {
    const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    return `${enc({ alg: 'RS256' })}.${enc(claims)}.sig`;
};
const GOOD = { aud: WORK_IQ_RESOURCE, scp: 'WorkIQ.Read WorkIQAgent.Ask', oid: MEMBER, azp: AGENT, tid: TENANT };
const input = {
    entraTenantId: TENANT,
    blueprintAppId: BLUEPRINT,
    clientSecret: 's3cret', // pragma: allowlist secret — a fixture
    agentAppId: AGENT,
    memberAccessToken: MEMBER_TOKEN,
    memberObjectId: MEMBER,
};
const issues = (claims: Record<string, unknown>) =>
    mockSafeFetch
        .mockResolvedValueOnce(json(200, { access_token: 'T1' }))
        .mockResolvedValueOnce(json(200, { access_token: jwt(claims) }));
const formOf = (n: number) => Object.fromEntries(new URLSearchParams(String(mockSafeFetch.mock.calls[n][1]?.body)));

beforeEach(() => mockSafeFetch.mockReset());

describe('requestWorkIqOboToken', () => {
    it('makes the two documented hops to the fixed host and returns the Work IQ token', async () => {
        issues(GOOD);
        await expect(requestWorkIqOboToken(input)).resolves.toEqual({ ok: true, token: jwt(GOOD) });

        const [[url1], [url2]] = mockSafeFetch.mock.calls;
        expect(url1).toBe(`https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`);
        expect(url2).toBe(url1);
        expect(formOf(0)).toEqual({
            grant_type: 'client_credentials',
            client_id: BLUEPRINT,
            client_secret: 's3cret', // pragma: allowlist secret — a fixture
            scope: 'api://AzureADTokenExchange/.default',
            fmi_path: AGENT,
            client_info: '2',
        });
        expect(formOf(1)).toEqual({
            grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            client_id: AGENT,
            client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
            client_assertion: 'T1',
            assertion: MEMBER_TOKEN,
            requested_token_use: 'on_behalf_of',
            scope: 'api://workiq.svc.cloud.microsoft/.default',
        });
    });

    it('accepts the bare Work IQ application id as the audience, and appid in place of azp', async () => {
        const claims = { ...GOOD, aud: WORK_IQ_APP_ID, azp: undefined, appid: AGENT };
        issues(claims);
        await expect(requestWorkIqOboToken(input)).resolves.toEqual({ ok: true, token: jwt(claims) });
    });

    it.each([
        ['an app-only token (no scp)', { ...GOOD, scp: undefined }, 'TOKEN_NOT_DELEGATED'],
        ['a token naming no user', { ...GOOD, oid: undefined }, 'TOKEN_NOT_DELEGATED'],
        ['a token for another resource', { ...GOOD, aud: 'https://graph.microsoft.com' }, 'TOKEN_NOT_FOR_WORK_IQ'],
        ['a token for another member', { ...GOOD, oid: '55555555-2222-4333-8444-555555555555' }, 'TOKEN_NOT_FOR_THIS_MEMBER'],
        ['a token issued to another app', { ...GOOD, azp: BLUEPRINT }, 'TOKEN_NOT_FOR_THIS_AGENT'],
        ['a token from another tenant', { ...GOOD, tid: '66666666-2222-4333-8444-555555555555' }, 'TOKEN_NOT_FOR_THIS_AGENT'],
    ])('refuses %s', async (_label, claims, refusal) => {
        issues(claims);
        await expect(requestWorkIqOboToken(input)).resolves.toEqual({ ok: false, refusal });
    });

    it('refuses a token that is not a readable JWT', async () => {
        mockSafeFetch
            .mockResolvedValueOnce(json(200, { access_token: 'T1' }))
            .mockResolvedValueOnce(json(200, { access_token: 'opaque' }));
        await expect(requestWorkIqOboToken(input)).resolves.toEqual({ ok: false, refusal: 'UNEXPECTED_RESPONSE' });
    });

    it('tells the blueprint\'s refusal from the on-behalf-of refusal, and asks no second hop after the first fails', async () => {
        mockSafeFetch.mockResolvedValueOnce(json(400, { error: 'invalid_client' }));
        await expect(requestWorkIqOboToken(input)).resolves.toEqual({ ok: false, refusal: 'BLUEPRINT_TOKEN_REFUSED' });
        expect(mockSafeFetch).toHaveBeenCalledTimes(1);

        mockSafeFetch.mockReset();
        mockSafeFetch
            .mockResolvedValueOnce(json(200, { access_token: 'T1' }))
            .mockResolvedValueOnce(json(400, { error: 'invalid_grant', error_description: 'AADSTS50013 …' }));
        await expect(requestWorkIqOboToken(input)).resolves.toEqual({ ok: false, refusal: 'ON_BEHALF_OF_REFUSED' });
    });

    it('reports a rate limit and an outage as transient, never as a refusal', async () => {
        mockSafeFetch
            .mockResolvedValueOnce(json(200, { access_token: 'T1' }))
            .mockResolvedValueOnce(json(429, {}));
        await expect(requestWorkIqOboToken(input)).resolves.toEqual({ ok: false, transient: 'RATE_LIMITED' });

        mockSafeFetch.mockReset();
        mockSafeFetch.mockRejectedValueOnce(new Error('ECONNRESET'));
        await expect(requestWorkIqOboToken(input)).resolves.toEqual({ ok: false, transient: 'UNREACHABLE' });
    });

    it.each([
        ['a tenant that is not a GUID', { entraTenantId: 'contoso.onmicrosoft.com' }],
        ['an agent app id that is not a GUID', { agentAppId: 'agent' }],
        ['a member object id that is not a GUID', { memberObjectId: 'member' }],
        ['no member token', { memberAccessToken: '' }],
    ])('sends nothing for %s', async (_label, over) => {
        await expect(requestWorkIqOboToken({ ...input, ...over })).resolves.toEqual({
            ok: false,
            refusal: 'UNEXPECTED_RESPONSE',
        });
        expect(mockSafeFetch).not.toHaveBeenCalled();
    });
});
