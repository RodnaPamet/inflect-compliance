/**
 * Entra's token endpoint, as an agent identity's tokens are obtained through
 * the blueprint (docs/microsoft-agent-365-integration-design.md, "Identity").
 *
 * Every agent identity token starts with the same first hop: the blueprint,
 * with its secret, asks for a token-exchange token whose `fmi_path` names the
 * agent identity. The second hop differs by use: the observability exporter
 * asks for an app-only token (Step 3b); Work IQ asks for an on-behalf-of token
 * that carries the member (Step 5b). Both read their result through
 * `readIssuedClaims`, so a token Entra issued for something else is refused
 * before it is sent anywhere.
 *
 * Fixed host, GUID path segments, and nothing Entra writes is returned: each
 * failure is a code of ours. Tokens are returned to the caller and never logged.
 *
 * @module app-layer/integrations/providers/microsoft-agent-365/entra-token-exchange
 */
import { safeFetch } from '@/app-layer/automation/webhook-safety';
import { ENTRA_GUID_SHAPE } from '../../config-schema';
import { MICROSOFT_LOGIN_ORIGIN, readCappedJson } from './graph-http';

/** The token-exchange audience the blueprint's first-hop token is for. */
export const TOKEN_EXCHANGE_SCOPE = 'api://AzureADTokenExchange/.default';

/** The client-assertion type a token-exchange token is presented as. */
export const JWT_BEARER_ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';

const TIMEOUT_MS = 15_000;
const MAX_TOKEN_BODY_BYTES = 64 * 1024;

/** Retry later: nothing was decided about the credential or the tenant. */
export type TransientFailure = 'RATE_LIMITED' | 'UNREACHABLE' | 'SERVICE_UNAVAILABLE';

export type TokenRequestResult =
    | { ok: true; token: string }
    | { ok: false; transient: TransientFailure }
    | { ok: false; refused: true };

/** The tenant's token endpoint. Null unless the tenant is a GUID. */
export function tokenEndpointFor(entraTenantId: string): string | null {
    return ENTRA_GUID_SHAPE.test(entraTenantId) ? `${MICROSOFT_LOGIN_ORIGIN}/${entraTenantId}/oauth2/v2.0/token` : null;
}

/** One form POST to the token endpoint. A 429 or 5xx is transient; anything else unsuccessful is refused. */
export async function entraTokenRequest(url: string, form: Record<string, string>): Promise<TokenRequestResult> {
    let res: Response;
    try {
        res = await safeFetch(url, {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
            body: new URLSearchParams(form).toString(),
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
    } catch {
        return { ok: false, transient: 'UNREACHABLE' };
    }
    const body = await readCappedJson(res, MAX_TOKEN_BODY_BYTES);
    if (res.ok) {
        const token = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).access_token : undefined;
        return typeof token === 'string' && token ? { ok: true, token } : { ok: false, refused: true };
    }
    if (res.status === 429) return { ok: false, transient: 'RATE_LIMITED' };
    if (res.status >= 500) return { ok: false, transient: 'UNREACHABLE' };
    return { ok: false, refused: true };
}

/**
 * Hop 1: the blueprint's token-exchange token for one agent identity. It is
 * only ever a client assertion for the agent identity's own second hop.
 */
export function requestBlueprintExchangeToken(input: {
    tokenUrl: string;
    blueprintAppId: string;
    clientSecret: string;
    agentAppId: string;
}): Promise<TokenRequestResult> {
    return entraTokenRequest(input.tokenUrl, {
        grant_type: 'client_credentials',
        client_id: input.blueprintAppId,
        client_secret: input.clientSecret,
        scope: TOKEN_EXCHANGE_SCOPE,
        fmi_path: input.agentAppId,
        client_info: '2',
    });
}

export interface IssuedClaims {
    aud: string | null;
    /** Delegated scopes; null on an app-only token. */
    scp: string | null;
    /** The client the token was issued to (`appid`, or `azp` in v2 tokens). */
    appId: string | null;
    tid: string | null;
    /** The user a delegated token is for; null on an app-only token. */
    oid: string | null;
}

/**
 * The claims of a token Entra has JUST ISSUED TO US, read without verifying the
 * signature: it came over TLS from Entra in answer to our own request, and is
 * read only to refuse sending it somewhere it was not meant for. Never reuse
 * this to decide who somebody else is.
 */
export function readIssuedClaims(token: string): IssuedClaims | null {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    try {
        const p = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>;
        const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
        const aud = Array.isArray(p.aud) ? str(p.aud[0]) : str(p.aud);
        return { aud, scp: str(p.scp), appId: str(p.appid) ?? str(p.azp), tid: str(p.tid), oid: str(p.oid) };
    } catch {
        return null;
    }
}
