/**
 * Agent 365 Step 6c (#6341): where a reply may go, the token it is sent with,
 * and how Bot Framework's answer is read. Owner decisions 2026-12-13: the
 * signed service URL AND a host on the list; the documented two-hop exchange
 * for `https://api.botframework.com/.default`.
 */
const mockSafeFetch = jest.fn<Promise<Response>, [string, RequestInit | undefined]>();
jest.mock('@/app-layer/automation/webhook-safety', () => ({
    safeFetch: (url: string, init?: RequestInit) => mockSafeFetch(url, init),
}));

import {
    BOT_FRAMEWORK_AUDIENCE,
    checkReplyServiceUrl,
    MAX_REPLY_TEXT_CHARS,
    postReplyActivity,
    replyActivityUrl,
    requestAgentBotFrameworkToken,
} from '@/app-layer/integrations/providers/microsoft-agent-365/bot-framework-reply';
import { AGENT365_REPLIES_ACTIVE } from '@/app-layer/integrations/providers/microsoft-agent-365/reply-activation';

const TENANT = '11111111-2222-4333-8444-555555555555';
const BLUEPRINT = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const AGENT = '77777777-2222-4333-8444-555555555555';

function jwt(claims: Record<string, unknown>): string {
    const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    return `${enc({ alg: 'RS256' })}.${enc(claims)}.sig`;
}
function json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

beforeEach(() => mockSafeFetch.mockReset());

describe('the switch', () => {
    it('is off, until a live tenant proves the reply', () => {
        expect(AGENT365_REPLIES_ACTIVE).toBe(false);
    });
});

describe('checkReplyServiceUrl', () => {
    it('admits Microsoft\'s Teams service host, keeping its regional path', () => {
        expect(checkReplyServiceUrl('https://smba.trafficmanager.net/emea/')).toEqual({
            ok: true,
            base: 'https://smba.trafficmanager.net/emea',
        });
        expect(checkReplyServiceUrl('https://SMBA.trafficmanager.net/amer/11111111/')).toEqual({
            ok: true,
            base: 'https://smba.trafficmanager.net/amer/11111111',
        });
    });

    it.each([
        ['https://attacker.example/', 'SERVICE_HOST_NOT_ALLOWED', 'attacker.example'],
        ['https://smba.trafficmanager.net.attacker.example/', 'SERVICE_HOST_NOT_ALLOWED', 'smba.trafficmanager.net.attacker.example'],
        ['https://evil.smba.trafficmanager.net/', 'SERVICE_HOST_NOT_ALLOWED', 'evil.smba.trafficmanager.net'],
        ['http://smba.trafficmanager.net/', 'SERVICE_URL_NOT_HTTPS', 'smba.trafficmanager.net'],
        ['https://user:pw@smba.trafficmanager.net/', 'SERVICE_URL_NOT_HTTPS', 'smba.trafficmanager.net'],
        ['https://smba.trafficmanager.net:8443/', 'SERVICE_URL_NOT_HTTPS', 'smba.trafficmanager.net'],
        ['https://smba.trafficmanager.net/emea/?x=1', 'SERVICE_URL_UNREADABLE', 'smba.trafficmanager.net'],
        ['not a url', 'SERVICE_URL_UNREADABLE', null],
    ])('refuses %s', (url, refusal, host) => {
        expect(checkReplyServiceUrl(url)).toEqual({ ok: false, refusal, host });
    });

    it('encodes the conversation and activity into their path segments', () => {
        expect(replyActivityUrl('https://smba.trafficmanager.net/emea', 'a:1/../x', 'id#1')).toBe(
            'https://smba.trafficmanager.net/emea/v3/conversations/a%3A1%2F..%2Fx/activities/id%231',
        );
    });
});

describe('requestAgentBotFrameworkToken', () => {
    const input = { entraTenantId: TENANT, blueprintAppId: BLUEPRINT, clientSecret: 'fixture', agentAppId: AGENT }; // pragma: allowlist secret — a fixture
    function answering(claims: Record<string, unknown>) {
        mockSafeFetch.mockImplementation(async (_url, init) => {
            const form = new URLSearchParams(String(init?.body));
            return form.get('client_assertion') ? json(200, { access_token: jwt(claims) }) : json(200, { access_token: 'first-hop' });
        });
    }

    it('takes the documented two hops and asks for the Bot Framework scope', async () => {
        answering({ aud: BOT_FRAMEWORK_AUDIENCE, appid: AGENT, tid: TENANT });
        const result = await requestAgentBotFrameworkToken(input);
        expect(result.ok).toBe(true);
        const forms = mockSafeFetch.mock.calls.map(([, init]) => new URLSearchParams(String(init?.body)));
        expect(forms[0].get('fmi_path')).toBe(AGENT);
        expect(forms[0].get('scope')).toBe('api://AzureADTokenExchange/.default');
        expect(forms[1].get('client_id')).toBe(AGENT);
        expect(forms[1].get('client_assertion')).toBe('first-hop');
        expect(forms[1].get('scope')).toBe('https://api.botframework.com/.default');
    });

    it.each([
        [{ aud: 'https://graph.microsoft.com', appid: AGENT, tid: TENANT }, 'TOKEN_NOT_FOR_BOT_FRAMEWORK'],
        [{ aud: BOT_FRAMEWORK_AUDIENCE, appid: AGENT, tid: TENANT, scp: 'User.Read' }, 'TOKEN_NOT_FOR_BOT_FRAMEWORK'],
        [{ aud: BOT_FRAMEWORK_AUDIENCE, appid: BLUEPRINT, tid: TENANT }, 'TOKEN_NOT_FOR_THIS_AGENT'],
        [{ aud: BOT_FRAMEWORK_AUDIENCE, appid: AGENT, tid: '99999999-2222-4333-8444-555555555555' }, 'TOKEN_NOT_FOR_THIS_AGENT'],
    ])('refuses a token it did not ask for: %o', async (claims, refusal) => {
        answering(claims);
        expect(await requestAgentBotFrameworkToken(input)).toEqual({ ok: false, refusal });
    });

    it('a 503 from Entra is transient; a 400 is refused', async () => {
        mockSafeFetch.mockResolvedValueOnce(json(503, {}));
        expect(await requestAgentBotFrameworkToken(input)).toEqual({ ok: false, transient: 'UNREACHABLE' });
        mockSafeFetch.mockResolvedValueOnce(json(400, { error: 'invalid_client' }));
        expect(await requestAgentBotFrameworkToken(input)).toEqual({ ok: false, refusal: 'BLUEPRINT_TOKEN_REFUSED' });
    });

    it('refuses an identifier that is not a GUID before asking anybody', async () => {
        expect(await requestAgentBotFrameworkToken({ ...input, agentAppId: 'x/../y' })).toEqual({ ok: false, refusal: 'UNEXPECTED_RESPONSE' });
        expect(mockSafeFetch).not.toHaveBeenCalled();
    });
});

describe('postReplyActivity', () => {
    const post = (text = 'hello') =>
        postReplyActivity({ base: 'https://smba.trafficmanager.net/emea', conversationId: 'c', activityId: 'a', token: 't', text });

    it.each([
        [200, { ok: true }],
        [201, { ok: true }],
        [429, { ok: false, transient: 'RATE_LIMITED' }],
        [502, { ok: false, transient: 'SERVICE_UNAVAILABLE' }],
        [401, { ok: false, refused: 'BOT_FRAMEWORK_REFUSED_CREDENTIAL' }],
        [403, { ok: false, refused: 'BOT_FRAMEWORK_REFUSED_CREDENTIAL' }],
        [404, { ok: false, rejected: 'CONVERSATION_NOT_FOUND' }],
        [400, { ok: false, rejected: 'BOT_FRAMEWORK_REJECTED' }],
    ])('reads %i as %o', async (status, expected) => {
        mockSafeFetch.mockResolvedValueOnce(json(status, { message: 'whatever Microsoft wrote' }));
        expect(await post()).toEqual(expected);
    });

    it('a network failure is transient', async () => {
        mockSafeFetch.mockRejectedValueOnce(new Error('ECONNRESET'));
        expect(await post()).toEqual({ ok: false, transient: 'UNREACHABLE' });
    });

    it('sends one plain-text reply and bounds its length', async () => {
        mockSafeFetch.mockResolvedValueOnce(json(201, {}));
        await post('x'.repeat(MAX_REPLY_TEXT_CHARS + 50));
        const [url, init] = mockSafeFetch.mock.calls[0];
        expect(url).toBe('https://smba.trafficmanager.net/emea/v3/conversations/c/activities/a');
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer t');
        const body = JSON.parse(String(init?.body)) as { type: string; textFormat: string; text: string; replyToId: string };
        expect(body).toMatchObject({ type: 'message', textFormat: 'plain', replyToId: 'a' });
        expect(body.text).toHaveLength(MAX_REPLY_TEXT_CHARS);
        expect(body.text.endsWith('…')).toBe(true);
    });
});
