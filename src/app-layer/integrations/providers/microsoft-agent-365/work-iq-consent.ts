/**
 * The member's sign-in for Work IQ (Microsoft Agent 365, Step 5a; owner
 * decisions of 2026-12-13): the authorize URL, the code exchange and the
 * checks on the token Entra issues.
 *
 * WHY A SEPARATE SIGN-IN. Work IQ accepts only a person's delegated token, and
 * Entra's agent on-behalf-of flow requires that token to be issued for the
 * customer's BLUEPRINT (`aud` = the blueprint's client id; any other audience
 * is refused, AADSTS50013). The blueprint cannot sign anybody in itself, so a
 * client app does: the CUSTOMER'S own web app (decision 2), whose id and secret
 * are on the Agent 365 connection. Inflect's own "Sign in with Microsoft" is a
 * different app and is not used here.
 *
 * NO REFRESH TOKEN (decision 3). The scope list never includes
 * `offline_access`, so Entra issues none; one that arrives anyway is dropped
 * here and never reaches a caller. The access token lives for one run.
 *
 * Hosts are fixed: the authorize and token endpoints are a constant origin and
 * the tenant id, which must be a GUID. The exchange goes through `safeFetch`.
 * Nothing Entra writes is shown, logged or returned: each failure is a fixed
 * code of ours.
 *
 * @module integrations/providers/microsoft-agent-365/work-iq-consent
 */
import { safeFetch } from '@/app-layer/automation/webhook-safety';
import { ENTRA_GUID_SHAPE, WORK_IQ_USER_SCOPE_SHAPE } from '../../config-schema';
import { MICROSOFT_LOGIN_ORIGIN, readCappedJson } from './graph-http';

/** The default scope the sign-in app asks for on the blueprint. */
export function defaultWorkIqUserScope(blueprintAppId: string): string {
    return `api://${blueprintAppId}/access_agent`;
}

/** The connection's configured scope, or the default. Null when unusable. */
export function workIqUserScopeOf(config: Record<string, unknown>, blueprintAppId: string): string | null {
    const raw = typeof config.workIqUserScope === 'string' ? config.workIqUserScope.trim() : '';
    if (!raw) return ENTRA_GUID_SHAPE.test(blueprintAppId) ? defaultWorkIqUserScope(blueprintAppId) : null;
    return WORK_IQ_USER_SCOPE_SHAPE.test(raw) ? raw : null;
}

/**
 * The audiences a token for `scope` may carry: the scope's resource as written
 * (`api://X`) and, when X is a GUID, the bare id Entra puts in v2 tokens.
 */
export function audiencesForScope(scope: string): ReadonlySet<string> {
    const resource = scope.slice(0, scope.lastIndexOf('/')).toLowerCase();
    const bare = resource.startsWith('api://') ? resource.slice('api://'.length) : resource;
    return new Set(ENTRA_GUID_SHAPE.test(bare) ? [resource, bare] : [resource]);
}

export function buildWorkIqAuthorizeUrl(input: {
    entraTenantId: string;
    clientId: string;
    redirectUri: string;
    scope: string;
    state: string;
    codeChallenge: string;
}): string {
    if (!ENTRA_GUID_SHAPE.test(input.entraTenantId) || !ENTRA_GUID_SHAPE.test(input.clientId)) {
        throw new Error('work iq authorize: tenant and client must be GUIDs');
    }
    const url = new URL(`${MICROSOFT_LOGIN_ORIGIN}/${input.entraTenantId}/oauth2/v2.0/authorize`);
    url.searchParams.set('client_id', input.clientId);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('redirect_uri', input.redirectUri);
    url.searchParams.set('response_mode', 'query');
    // The blueprint's scope only: no `offline_access`, so no refresh token.
    url.searchParams.set('scope', input.scope);
    url.searchParams.set('state', input.state);
    url.searchParams.set('code_challenge', input.codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    // A member with several Microsoft accounts chooses; the callback then
    // refuses any account that is not their own.
    url.searchParams.set('prompt', 'select_account');
    return url.toString();
}

/** Why an exchange produced no usable token. A closed set, one sentence each in the UI. */
export type WorkIqExchangeRefusal =
    | 'EXCHANGE_REFUSED'
    | 'CONSENT_REQUIRED'
    | 'UNREACHABLE'
    | 'WRONG_TENANT'
    | 'NOT_FOR_THE_BLUEPRINT'
    | 'NOT_DELEGATED'
    | 'UNREADABLE';

export type WorkIqExchangeResult =
    | { ok: true; accessToken: string; expiresAt: Date; objectId: string }
    | { ok: false; refusal: WorkIqExchangeRefusal };

/** A token is never kept longer than this, whatever Entra says. */
const MAX_TOKEN_LIFETIME_MS = 2 * 60 * 60 * 1000;
const TIMEOUT_MS = 10_000;

/** Entra's codes for a scope nobody consented to (AADSTS65001, 65004). */
const CONSENT_CODES: ReadonlySet<number> = new Set([65001, 65004]);

export async function exchangeWorkIqCode(input: {
    entraTenantId: string;
    clientId: string;
    clientSecret: string;
    code: string;
    redirectUri: string;
    codeVerifier: string;
    scope: string;
    /**
     * The audiences the issued token may carry. Defaults to the scope's own
     * resource (the blueprint, for a member's run sign-in); a tool review
     * passes Work IQ's two (`WORK_IQ_AUDIENCES`).
     */
    audiences?: ReadonlySet<string>;
    now?: () => number;
}): Promise<WorkIqExchangeResult> {
    const now = input.now ?? Date.now;
    if (!ENTRA_GUID_SHAPE.test(input.entraTenantId) || !ENTRA_GUID_SHAPE.test(input.clientId)) {
        return { ok: false, refusal: 'EXCHANGE_REFUSED' };
    }
    let res: Response;
    try {
        res = await safeFetch(`${MICROSOFT_LOGIN_ORIGIN}/${input.entraTenantId}/oauth2/v2.0/token`, {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
            body: new URLSearchParams({
                grant_type: 'authorization_code',
                client_id: input.clientId,
                client_secret: input.clientSecret,
                code: input.code,
                redirect_uri: input.redirectUri,
                code_verifier: input.codeVerifier,
                scope: input.scope,
            }).toString(),
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
    } catch {
        return { ok: false, refusal: 'UNREACHABLE' };
    }
    const body = await readCappedJson(res, 64 * 1024);
    if (!res.ok) {
        if (res.status >= 500 || res.status === 429) return { ok: false, refusal: 'UNREACHABLE' };
        const codes = field(body, 'error_codes');
        if (Array.isArray(codes) && codes.some((c) => typeof c === 'number' && CONSENT_CODES.has(c))) {
            return { ok: false, refusal: 'CONSENT_REQUIRED' };
        }
        return { ok: false, refusal: 'EXCHANGE_REFUSED' };
    }
    // `refresh_token` is deliberately not read: none was asked for, and one
    // that arrives anyway is dropped with the rest of the body.
    const accessToken = field(body, 'access_token');
    if (typeof accessToken !== 'string' || !accessToken) return { ok: false, refusal: 'UNREADABLE' };

    const claims = readOwnDelegatedClaims(accessToken);
    if (!claims) return { ok: false, refusal: 'UNREADABLE' };
    if (claims.tid?.toLowerCase() !== input.entraTenantId.toLowerCase()) return { ok: false, refusal: 'WRONG_TENANT' };
    if (!claims.aud || !(input.audiences ?? audiencesForScope(input.scope)).has(claims.aud.toLowerCase())) {
        return { ok: false, refusal: 'NOT_FOR_THE_BLUEPRINT' };
    }
    // A person's token: delegated scopes, an object id, and not an app token.
    if (!claims.scp || !claims.oid || !ENTRA_GUID_SHAPE.test(claims.oid) || claims.idtyp === 'app') {
        return { ok: false, refusal: 'NOT_DELEGATED' };
    }

    const nowMs = now();
    const expiresIn = field(body, 'expires_in');
    const bySeconds = typeof expiresIn === 'number' && expiresIn > 0 ? nowMs + expiresIn * 1000 : null;
    const byClaim = claims.exp !== null ? claims.exp * 1000 : null;
    const candidates = [bySeconds, byClaim, nowMs + MAX_TOKEN_LIFETIME_MS].filter((v): v is number => v !== null);
    const expiresAt = Math.min(...candidates);
    if (expiresAt <= nowMs) return { ok: false, refusal: 'UNREADABLE' };

    return { ok: true, accessToken, expiresAt: new Date(expiresAt), objectId: claims.oid.toLowerCase() };
}

/**
 * The claims of a token Entra has JUST ISSUED TO US, read without verifying the
 * signature: it came over TLS from Entra in answer to our own code exchange,
 * and is read only to refuse keeping a token that is not what we asked for.
 * Never reuse this to decide who somebody else is.
 */
function readOwnDelegatedClaims(token: string): {
    aud: string | null;
    scp: string | null;
    oid: string | null;
    tid: string | null;
    idtyp: string | null;
    exp: number | null;
} | null {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    try {
        const p = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>;
        const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
        return {
            aud: Array.isArray(p.aud) ? str(p.aud[0]) : str(p.aud),
            scp: str(p.scp),
            oid: str(p.oid),
            tid: str(p.tid),
            idtyp: str(p.idtyp),
            exp: typeof p.exp === 'number' ? p.exp : null,
        };
    } catch {
        return null;
    }
}

function field(body: unknown, key: string): unknown {
    return typeof body === 'object' && body !== null ? (body as Record<string, unknown>)[key] : undefined;
}
