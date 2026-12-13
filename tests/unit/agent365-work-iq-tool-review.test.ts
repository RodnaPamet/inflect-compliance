/**
 * Reading a Work IQ server's tools (Agent 365 Step 5b2): the pieces below the
 * usecase, over a faux `safeFetch` and the real flow sealing.
 *
 *   ADDRESS   a Work IQ server is recognised by its host alone.
 *   FLOW      a tool review rides the member's sign-in cookie with its
 *             purpose and connection sealed in; a cookie written before the
 *             purpose existed reads as a run sign-in; a review naming no
 *             connection is refused.
 *   AUDIENCE  the code exchange accepts Work IQ's audiences only when asked
 *             for them; the default stays the blueprint's.
 *   TEST      the connection's Test button contacts nothing for a Work IQ
 *             address and says where its tools are read instead.
 */
const mockSafeFetch = jest.fn<Promise<Response>, [string, RequestInit | undefined]>();
jest.mock('@/app-layer/automation/webhook-safety', () => ({
    ...jest.requireActual('@/app-layer/automation/webhook-safety'),
    safeFetch: (url: string, init?: RequestInit) => mockSafeFetch(url, init),
}));

import { createHmac, hkdfSync } from 'crypto';
import { NextRequest, NextResponse } from 'next/server';

import { env } from '@/env';
import {
    WORK_IQ_CALLBACK_PATH,
    WORK_IQ_FLOW_COOKIE,
    prepareWorkIqOAuthFlow,
    readWorkIqOAuthFlow,
} from '@/app-layer/integrations/providers/microsoft-agent-365/work-iq-flow';
import { exchangeWorkIqCode } from '@/app-layer/integrations/providers/microsoft-agent-365/work-iq-consent';
import {
    WORK_IQ_APP_ID,
    WORK_IQ_AUDIENCES,
    WORK_IQ_MCP_URL,
    WORK_IQ_SCOPE,
    isWorkIqServerUrl,
} from '@/app-layer/integrations/providers/microsoft-agent-365/work-iq-server';
import { McpServerProvider } from '@/app-layer/integrations/providers/mcp-server-provider';

const NOW = 1_800_000_000_000;
const TID = '11111111-2222-4333-8444-555555555555';
const CLIENT = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const OID = '0f0f0f0f-1111-4222-8333-444444444444';

const requestWith = (value: string) => {
    const req = new NextRequest(`https://app.example${WORK_IQ_CALLBACK_PATH}`);
    req.cookies.set(WORK_IQ_FLOW_COOKIE, value);
    return req;
};
const cookieOf = (bind: (res: NextResponse) => void) => {
    const res = NextResponse.json({});
    bind(res);
    return res.cookies.get(WORK_IQ_FLOW_COOKIE)!.value;
};
/** Seal a body as the flow module does, to stand in for a cookie an older build wrote. */
const sealed = (body: Record<string, unknown>) => {
    const key = Buffer.from(hkdfSync('sha256', env.AUTH_SECRET, '', 'inflect-agent365-work-iq-flow-v1', 32));
    const b = Buffer.from(JSON.stringify(body)).toString('base64url');
    return `${b}.${createHmac('sha256', key).update(b).digest('base64url')}`;
};

beforeEach(() => mockSafeFetch.mockReset());

describe('a Work IQ address', () => {
    it.each([
        [WORK_IQ_MCP_URL, true],
        ['https://WORKIQ.svc.cloud.microsoft/mcp/', true],
        ['https://workiq.svc.cloud.microsoft:443/other', true],
        ['https://workiq.svc.cloud.microsoft.example.com/mcp', false],
        ['https://mcp.svc.cloud.microsoft/mcp', false],
        ['not a url', false],
        [undefined, false],
    ])('%s → %s', (url, expected) => {
        expect(isWorkIqServerUrl(url)).toBe(expected);
    });
});

describe('the flow cookie carries a tool review', () => {
    it('seals the purpose and the connection, and reads them back', () => {
        const flow = prepareWorkIqOAuthFlow(
            { tenantSlug: 'acme', userId: 'u1', purpose: 'TOOL_REVIEW', connectionId: 'conn_1' },
            () => NOW,
        );
        const read = readWorkIqOAuthFlow(requestWith(cookieOf(flow.bind)), flow.state, () => NOW);
        expect(read).toMatchObject({ ok: true, flow: { purpose: 'TOOL_REVIEW', connectionId: 'conn_1', agentId: null } });
    });

    it('reads a run sign-in, and a cookie written before the purpose existed, as RUN with no connection', () => {
        const flow = prepareWorkIqOAuthFlow({ tenantSlug: 'acme', userId: 'u1', agentId: 'a1' }, () => NOW);
        expect(readWorkIqOAuthFlow(requestWith(cookieOf(flow.bind)), flow.state, () => NOW)).toMatchObject({
            ok: true,
            flow: { purpose: 'RUN', connectionId: null },
        });
        const old = sealed({ id: 'state-1', tenantSlug: 'acme', userId: 'u1', agentId: null, codeVerifier: 'v'.repeat(43), exp: NOW / 1000 + 60 });
        expect(readWorkIqOAuthFlow(requestWith(old), 'state-1', () => NOW)).toMatchObject({
            ok: true,
            flow: { purpose: 'RUN', connectionId: null },
        });
    });

    it('refuses a review that names no connection, and a purpose it does not know', () => {
        const base = { id: 'state-1', tenantSlug: 'acme', userId: 'u1', agentId: null, codeVerifier: 'v'.repeat(43), exp: NOW / 1000 + 60 };
        expect(readWorkIqOAuthFlow(requestWith(sealed({ ...base, purpose: 'TOOL_REVIEW', connectionId: null })), 'state-1', () => NOW))
            .toMatchObject({ ok: false, reason: 'MALFORMED' });
        expect(readWorkIqOAuthFlow(requestWith(sealed({ ...base, purpose: 'OTHER' })), 'state-1', () => NOW))
            .toMatchObject({ ok: false, reason: 'MALFORMED' });
        expect(() => prepareWorkIqOAuthFlow({ tenantSlug: 'acme', userId: 'u1', purpose: 'TOOL_REVIEW' })).toThrow();
    });
});

describe('the code exchange for a review', () => {
    const tokenFor = (aud: string) => {
        const b = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
        return `${b({ alg: 'RS256' })}.${b({ aud, tid: TID, oid: OID, scp: 'WorkIQ.Read', exp: NOW / 1000 + 3600 })}.sig`;
    };
    const exchange = (aud: string, audiences?: ReadonlySet<string>) => {
        mockSafeFetch.mockResolvedValueOnce(
            new Response(JSON.stringify({ access_token: tokenFor(aud), expires_in: 3600 }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        );
        return exchangeWorkIqCode({
            entraTenantId: TID,
            clientId: CLIENT,
            clientSecret: 's', // pragma: allowlist secret — a fixture
            code: 'c',
            redirectUri: 'https://app.example/cb',
            codeVerifier: 'v'.repeat(43),
            scope: WORK_IQ_SCOPE,
            audiences,
            now: () => NOW,
        });
    };

    it('accepts either Work IQ audience when asked for them', async () => {
        await expect(exchange(WORK_IQ_APP_ID, WORK_IQ_AUDIENCES)).resolves.toMatchObject({ ok: true, objectId: OID });
        await expect(exchange('api://workiq.svc.cloud.microsoft', WORK_IQ_AUDIENCES)).resolves.toMatchObject({ ok: true });
    });

    it('refuses another resource, and the bare app id when only the scope decides', async () => {
        await expect(exchange('https://graph.microsoft.com', WORK_IQ_AUDIENCES)).resolves.toEqual({
            ok: false,
            refusal: 'NOT_FOR_THE_BLUEPRINT',
        });
        await expect(exchange(WORK_IQ_APP_ID)).resolves.toEqual({ ok: false, refusal: 'NOT_FOR_THE_BLUEPRINT' });
    });
});

describe('the Test button for a Work IQ server', () => {
    it('contacts nothing and says where the tools are read', async () => {
        const result = await new McpServerProvider().validateConnection(
            { url: WORK_IQ_MCP_URL },
            { authorization: 'Bearer pasted' },
        );
        expect(result.valid).toBe(false);
        expect(result.error).toMatch(/External tools/);
        expect(mockSafeFetch).not.toHaveBeenCalled();
    });
});
