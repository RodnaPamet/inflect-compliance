/**
 * The agent identity's reply to a Teams or Outlook message (Agent 365 Step 6c,
 * #6341; owner decisions 2026-12-13).
 *
 *   TOKEN   The documented exchange: the blueprint's token-exchange token
 *           (`fmi_path` names the agent identity), presented by the agent
 *           identity as its client assertion for the Bot Framework scope
 *           `https://api.botframework.com/.default`. The token is held to that
 *           audience, to app-only, to this agent and to this tenant before it
 *           is sent, because a token we did not ask for must not be the one we
 *           send.
 *   WHERE   The service URL the signed token named (6b stored it from the
 *           verified `serviceUrl` claim), AND a host on `REPLY_SERVICE_HOSTS`.
 *           A host off the list is refused and only its name is logged, by the
 *           caller.
 *   WHAT    One message activity, plain text, a reply to the activity that
 *           asked. Nothing Microsoft answers is returned: each outcome is a
 *           code of ours.
 *
 * @module app-layer/integrations/providers/microsoft-agent-365/bot-framework-reply
 */
import { safeFetch } from '@/app-layer/automation/webhook-safety';
import { ENTRA_GUID_SHAPE } from '../../config-schema';
import {
    entraTokenRequest,
    JWT_BEARER_ASSERTION_TYPE,
    readIssuedClaims,
    requestBlueprintExchangeToken,
    tokenEndpointFor,
    type TransientFailure,
} from './entra-token-exchange';
import { readCappedJson } from './graph-http';

export type { TransientFailure };

/** The scope the agent identity asks for to send through Bot Framework. */
export const BOT_FRAMEWORK_SCOPE = 'https://api.botframework.com/.default';

/** The audience the issued token must carry. */
export const BOT_FRAMEWORK_AUDIENCE = 'https://api.botframework.com';

/**
 * The hosts a reply may be sent to (owner decision 2026-12-13): Microsoft's
 * Teams channel service. A new host is a reviewed line here, added on the
 * evidence of a live delivery naming it.
 */
export const REPLY_SERVICE_HOSTS: ReadonlySet<string> = new Set(['smba.trafficmanager.net']);

/** Longest reply text sent. Teams accepts more; a reply is a pointer to the run. */
export const MAX_REPLY_TEXT_CHARS = 4_000;

const TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 16 * 1024;

export type ReplyTokenResult =
    | { ok: true; token: string }
    | { ok: false; transient: TransientFailure }
    | {
          ok: false;
          refusal:
              | 'BLUEPRINT_TOKEN_REFUSED'
              | 'AGENT_TOKEN_REFUSED'
              | 'TOKEN_NOT_FOR_BOT_FRAMEWORK'
              | 'TOKEN_NOT_FOR_THIS_AGENT'
              | 'UNEXPECTED_RESPONSE';
      };

/** The agent identity's app-only Bot Framework token, through the blueprint. */
export async function requestAgentBotFrameworkToken(input: {
    entraTenantId: string;
    blueprintAppId: string;
    clientSecret: string;
    agentAppId: string;
}): Promise<ReplyTokenResult> {
    const url = tokenEndpointFor(input.entraTenantId);
    if (!url || !ENTRA_GUID_SHAPE.test(input.blueprintAppId) || !ENTRA_GUID_SHAPE.test(input.agentAppId)) {
        return { ok: false, refusal: 'UNEXPECTED_RESPONSE' };
    }
    const first = await requestBlueprintExchangeToken({
        tokenUrl: url,
        blueprintAppId: input.blueprintAppId,
        clientSecret: input.clientSecret,
        agentAppId: input.agentAppId,
    });
    if (!first.ok) return 'transient' in first ? first : { ok: false, refusal: 'BLUEPRINT_TOKEN_REFUSED' };

    const second = await entraTokenRequest(url, {
        grant_type: 'client_credentials',
        client_id: input.agentAppId,
        client_assertion_type: JWT_BEARER_ASSERTION_TYPE,
        client_assertion: first.token,
        scope: BOT_FRAMEWORK_SCOPE,
    });
    if (!second.ok) return 'transient' in second ? second : { ok: false, refusal: 'AGENT_TOKEN_REFUSED' };

    const claims = readIssuedClaims(second.token);
    if (!claims) return { ok: false, refusal: 'UNEXPECTED_RESPONSE' };
    if (claims.aud?.replace(/\/+$/, '').toLowerCase() !== BOT_FRAMEWORK_AUDIENCE || claims.scp !== null) {
        return { ok: false, refusal: 'TOKEN_NOT_FOR_BOT_FRAMEWORK' };
    }
    if (
        claims.appId?.toLowerCase() !== input.agentAppId.toLowerCase()
        || claims.tid?.toLowerCase() !== input.entraTenantId.toLowerCase()
    ) {
        return { ok: false, refusal: 'TOKEN_NOT_FOR_THIS_AGENT' };
    }
    return { ok: true, token: second.token };
}

export type ServiceUrlCheck =
    | { ok: true; base: string }
    | { ok: false; refusal: 'SERVICE_URL_UNREADABLE' | 'SERVICE_URL_NOT_HTTPS' | 'SERVICE_HOST_NOT_ALLOWED'; host: string | null };

/**
 * Where a reply may go: https, no credentials or port in the URL, and a host
 * on the list. The base keeps the service URL's path (Microsoft's regional
 * prefix), without a trailing slash.
 */
export function checkReplyServiceUrl(serviceUrl: string): ServiceUrlCheck {
    let url: URL;
    try {
        url = new URL(serviceUrl);
    } catch {
        return { ok: false, refusal: 'SERVICE_URL_UNREADABLE', host: null };
    }
    const host = url.hostname.toLowerCase();
    if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) {
        return { ok: false, refusal: 'SERVICE_URL_NOT_HTTPS', host };
    }
    if (!REPLY_SERVICE_HOSTS.has(host)) return { ok: false, refusal: 'SERVICE_HOST_NOT_ALLOWED', host };
    if (url.search || url.hash) return { ok: false, refusal: 'SERVICE_URL_UNREADABLE', host };
    return { ok: true, base: `https://${host}${url.pathname.replace(/\/+$/, '')}` };
}

/** The reply's address: the conversation's activities, answering one of them. */
export function replyActivityUrl(base: string, conversationId: string, activityId: string): string {
    return `${base}/v3/conversations/${encodeURIComponent(conversationId)}/activities/${encodeURIComponent(activityId)}`;
}

export type ReplyPostResult =
    | { ok: true }
    | { ok: false; transient: TransientFailure }
    | { ok: false; refused: 'BOT_FRAMEWORK_REFUSED_CREDENTIAL' }
    | { ok: false; rejected: 'BOT_FRAMEWORK_REJECTED' | 'CONVERSATION_NOT_FOUND' };

/** POST one plain-text message activity in reply to the activity that asked. */
export async function postReplyActivity(input: {
    base: string;
    conversationId: string;
    activityId: string;
    token: string;
    text: string;
}): Promise<ReplyPostResult> {
    const text = input.text.length > MAX_REPLY_TEXT_CHARS ? `${input.text.slice(0, MAX_REPLY_TEXT_CHARS - 1)}…` : input.text;
    let res: Response;
    try {
        res = await safeFetch(replyActivityUrl(input.base, input.conversationId, input.activityId), {
            method: 'POST',
            headers: {
                authorization: `Bearer ${input.token}`,
                'content-type': 'application/json',
                accept: 'application/json',
            },
            body: JSON.stringify({ type: 'message', textFormat: 'plain', text, replyToId: input.activityId }),
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
    } catch {
        return { ok: false, transient: 'UNREACHABLE' };
    }
    // Read and drop: nothing Microsoft writes is kept or returned.
    await readCappedJson(res, MAX_RESPONSE_BYTES);
    if (res.ok) return { ok: true };
    if (res.status === 429) return { ok: false, transient: 'RATE_LIMITED' };
    if (res.status >= 500) return { ok: false, transient: 'SERVICE_UNAVAILABLE' };
    if (res.status === 401 || res.status === 403) return { ok: false, refused: 'BOT_FRAMEWORK_REFUSED_CREDENTIAL' };
    if (res.status === 404) return { ok: false, rejected: 'CONVERSATION_NOT_FOUND' };
    return { ok: false, rejected: 'BOT_FRAMEWORK_REJECTED' };
}
