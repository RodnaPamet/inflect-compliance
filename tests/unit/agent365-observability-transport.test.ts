/**
 * The Agent 365 observability transport (#6338, Step 3b), over a mocked
 * `safeFetch`.
 *
 * Held here: the two token hops send exactly the documented form fields, to
 * the fixed host; the final token is refused unless it is for the service,
 * app-only, for this agent and for this tenant; a 503 is "ask again", never
 * "not eligible"; a 200 is classified by its per-sink answer, and an answer
 * with no readable sink is rejected rather than assumed sent; a 403 naming
 * `insufficient_scope` is the missing OtelWrite role; Microsoft's text is
 * never carried, only short snake_case codes.
 */
const mockSafeFetch = jest.fn<Promise<Response>, [string, RequestInit | undefined]>();
jest.mock('@/app-layer/automation/webhook-safety', () => ({
    safeFetch: (url: string, init?: RequestInit) => mockSafeFetch(url, init),
}));

import {
    AGENT365_OBSERVABILITY_APP_ID,
    classifyExportResponse,
    postAgentTraces,
    readObservabilityEligibility,
    requestAgentObservabilityToken,
} from '@/app-layer/integrations/providers/microsoft-agent-365/observability';

const TENANT = '11111111-2222-4333-8444-555555555555';
const BLUEPRINT = '33333333-2222-4333-8444-555555555555';
const AGENT = '22222222-2222-4333-8444-555555555555';

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const jwt = (claims: Record<string, unknown>): string => {
    const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    return `${enc({ alg: 'RS256' })}.${enc(claims)}.sig`;
};
const GOOD = { aud: AGENT365_OBSERVABILITY_APP_ID, appid: AGENT, tid: TENANT, roles: ['Agent365.Observability.OtelWrite'] };
const input = { entraTenantId: TENANT, blueprintAppId: BLUEPRINT, clientSecret: 's3cret', agentAppId: AGENT }; // pragma: allowlist secret — a fixture

beforeEach(() => mockSafeFetch.mockReset());

describe('requestAgentObservabilityToken', () => {
    it('makes the two documented hops to the fixed host and returns the agent token', async () => {
        mockSafeFetch
            .mockResolvedValueOnce(json(200, { access_token: 'T1' }))
            .mockResolvedValueOnce(json(200, { access_token: jwt(GOOD) }));
        const result = await requestAgentObservabilityToken(input);
        expect(result).toEqual({ ok: true, token: jwt(GOOD) });
        const [[url1, init1], [url2, init2]] = mockSafeFetch.mock.calls;
        expect(url1).toBe(`https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`);
        expect(url2).toBe(url1);
        expect(Object.fromEntries(new URLSearchParams(String(init1?.body)))).toEqual({
            grant_type: 'client_credentials',
            client_id: BLUEPRINT,
            client_secret: 's3cret', // pragma: allowlist secret — a fixture
            scope: 'api://AzureADTokenExchange/.default',
            fmi_path: AGENT,
            client_info: '2',
        });
        expect(Object.fromEntries(new URLSearchParams(String(init2?.body)))).toEqual({
            grant_type: 'client_credentials',
            client_id: AGENT,
            client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
            client_assertion: 'T1',
            scope: `${AGENT365_OBSERVABILITY_APP_ID}/.default`,
        });
    });

    it.each([
        ['another audience', { ...GOOD, aud: 'https://graph.microsoft.com' }, 'TOKEN_NOT_FOR_THE_SERVICE'],
        ['a delegated token', { ...GOOD, scp: 'User.Read' }, 'TOKEN_NOT_FOR_THE_SERVICE'],
        ['another agent', { ...GOOD, appid: BLUEPRINT }, 'TOKEN_NOT_FOR_THIS_AGENT'],
        ['another tenant', { ...GOOD, tid: '99999999-2222-4333-8444-555555555555' }, 'TOKEN_NOT_FOR_THIS_AGENT'],
    ])('refuses %s', async (_label, claims, refusal) => {
        mockSafeFetch
            .mockResolvedValueOnce(json(200, { access_token: 'T1' }))
            .mockResolvedValueOnce(json(200, { access_token: jwt(claims) }));
        expect(await requestAgentObservabilityToken(input)).toEqual({ ok: false, refusal });
    });

    it('tells a refused blueprint from a refused agent, and a 429 from both', async () => {
        mockSafeFetch.mockResolvedValueOnce(json(401, { error: 'invalid_client' }));
        expect(await requestAgentObservabilityToken(input)).toEqual({ ok: false, refusal: 'BLUEPRINT_TOKEN_REFUSED' });
        mockSafeFetch.mockResolvedValueOnce(json(200, { access_token: 'T1' })).mockResolvedValueOnce(json(400, { error: 'invalid_grant' }));
        expect(await requestAgentObservabilityToken(input)).toEqual({ ok: false, refusal: 'AGENT_TOKEN_REFUSED' });
        mockSafeFetch.mockResolvedValueOnce(json(429, {}));
        expect(await requestAgentObservabilityToken(input)).toEqual({ ok: false, transient: 'RATE_LIMITED' });
        mockSafeFetch.mockRejectedValueOnce(new Error('reset'));
        expect(await requestAgentObservabilityToken(input)).toEqual({ ok: false, transient: 'UNREACHABLE' });
    });

    it('sends nothing for an id that is not a GUID', async () => {
        expect(await requestAgentObservabilityToken({ ...input, agentAppId: '../x' })).toEqual({ ok: false, refusal: 'UNEXPECTED_RESPONSE' });
        expect(mockSafeFetch).not.toHaveBeenCalled();
    });
});

describe('readObservabilityEligibility', () => {
    it('reads enabled from the fixed eligibility URL with the tenant header', async () => {
        mockSafeFetch.mockResolvedValueOnce(json(200, { enabled: false }));
        expect(await readObservabilityEligibility('TOKEN', TENANT)).toEqual({ ok: true, enabled: false });
        const [url, init] = mockSafeFetch.mock.calls[0];
        expect(url).toBe(`https://agent365.svc.cloud.microsoft/observabilityService/tenants/${TENANT}/eligibility?api-version=1`);
        expect((init?.headers as Record<string, string>)['x-ms-tenant-id']).toBe(TENANT);
        expect((init?.headers as Record<string, string>).authorization).toBe('Bearer TOKEN');
    });

    it('reads a 503 as ask again, never as not eligible', async () => {
        mockSafeFetch.mockResolvedValueOnce(json(503, {}));
        expect(await readObservabilityEligibility('TOKEN', TENANT)).toEqual({ ok: false, transient: 'SERVICE_UNAVAILABLE' });
    });

    it('names the missing OtelWrite role', async () => {
        mockSafeFetch.mockResolvedValueOnce(json(403, { error: { code: 'insufficient_scope', message: 'text never kept' } }));
        expect(await readObservabilityEligibility('TOKEN', TENANT)).toEqual({ ok: false, refusal: 'MISSING_OTELWRITE_ROLE' });
    });
});

describe('postAgentTraces and the per-sink answer', () => {
    const sinks = (s: Record<string, unknown>) => ({ results: [{ sinks: s }] });

    it('posts to the agent URL and is SENT when a sink sent and none rejected', async () => {
        mockSafeFetch.mockResolvedValueOnce(
            json(200, sinks({ flashpoint: { status: 'sent' }, sentinel: { status: 'not_routed', reason: 'not_configured' } }), {
                'request-id': 'ABCDEF01-2222-4333-8444-555555555555',
            }),
        );
        const result = await postAgentTraces({ token: 'T', entraTenantId: TENANT, agentAppId: AGENT, body: '{}', spanCount: 3 });
        expect(result).toEqual({ kind: 'SENT', routedSpanCount: 3, correlationId: 'abcdef01-2222-4333-8444-555555555555' });
        expect(mockSafeFetch.mock.calls[0][0]).toBe(
            `https://agent365.svc.cloud.microsoft/observabilityService/tenants/${TENANT}/otlp/agents/${AGENT}/traces?api-version=1`,
        );
    });

    it.each([
        [sinks({ flashpoint: { status: 'sent' }, esp: { status: 'rejected', reason: 'schema_invalid' } }), { kind: 'REJECTED', reason: 'SCHEMA_INVALID' }],
        [sinks({ flashpoint: { status: 'not_routed', reason: 'tenant_not_licensed' } }), { kind: 'NOT_ROUTED', reason: 'TENANT_NOT_LICENSED' }],
        [{ partialSuccess: { rejectedSpans: 2 } }, { kind: 'REJECTED', reason: 'SPANS_REJECTED' }],
        [{}, { kind: 'REJECTED', reason: 'UNREADABLE_RESPONSE' }],
        [null, { kind: 'REJECTED', reason: 'UNREADABLE_RESPONSE' }],
        [sinks({ flashpoint: { status: 'rejected', reason: 'Some Free Text From Microsoft' } }), { kind: 'REJECTED', reason: 'SINK_REJECTED' }],
    ])('classifies %j', (body, expected) => {
        expect(classifyExportResponse(body, 3)).toEqual(expected);
    });

    it('maps the HTTP failures', async () => {
        const post = () => postAgentTraces({ token: 'T', entraTenantId: TENANT, agentAppId: AGENT, body: '{}', spanCount: 1 });
        mockSafeFetch.mockResolvedValueOnce(json(403, { error: 'insufficient_scope' }));
        expect(await post()).toEqual({ kind: 'REFUSED', reason: 'MISSING_OTELWRITE_ROLE' });
        mockSafeFetch.mockResolvedValueOnce(json(401, {}));
        expect(await post()).toEqual({ kind: 'REFUSED', reason: 'SERVICE_REFUSED' });
        mockSafeFetch.mockResolvedValueOnce(json(413, {}));
        expect(await post()).toMatchObject({ kind: 'REJECTED', reason: 'TOO_LARGE' });
        mockSafeFetch.mockResolvedValueOnce(json(502, {}));
        expect(await post()).toEqual({ kind: 'TRANSIENT', reason: 'UNREACHABLE' });
        mockSafeFetch.mockResolvedValueOnce(json(429, {}));
        expect(await post()).toEqual({ kind: 'TRANSIENT', reason: 'RATE_LIMITED' });
    });
});
