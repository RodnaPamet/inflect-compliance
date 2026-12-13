/**
 * `microsoft-agent-365` — the customer's own agent identity blueprint in
 * Microsoft Entra, connected so that Inflect can give its registered agents
 * Entra agent identities and report their activity to Agent 365 (Step 1 of
 * docs/microsoft-agent-365-integration-design.md, owner decision 1 of
 * 2026-12-12: customer-owned first).
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHOSE BLUEPRINT THIS IS
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The CUSTOMER'S. A blueprint is an app registration in the customer's own
 * tenant, made with the Agent 365 CLI (`a365 setup blueprint --no-endpoint`)
 * or in the Entra admin center. Its principal holds the Graph application
 * permission `AgentIdentity.CreateAsManager`, which lets it create, read,
 * update and delete the agent identities it is the parent of, and nothing
 * else. This step stores the blueprint's client id and secret and tests them.
 * It creates no agent identity: Step 2 does that, through the external write
 * ladder.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE HOSTS ARE FIXED, AND NO FIELD NAMES ONE
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The token endpoint is `https://login.microsoftonline.com/<tenant>/…`, built
 * from a constant and the tenant id, which must be a GUID (held at save by
 * `CONFIG_FIELD_RULES` and again here, because a Test of an unsaved
 * configuration never passed the save-time validator). The request goes
 * through `safeFetch`, the egress guard every outbound sink on a tenant-held
 * credential uses (`tests/guards/ssrf-egress-coverage.test.ts`).
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHAT TEST DOES: ONE TOKEN REQUEST, NOTHING WRITTEN
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * It asks Entra for the blueprint's own app-only token for Microsoft Graph
 * (the request Microsoft documents for creating agent identities) and reads
 * three claims of the token it is given: `tid` (the tenant), `appid` / `azp`
 * (the application) and `roles` (the application permissions granted). The
 * connection is valid only when the tenant and the application are the ones on
 * the form AND the roles include `AgentIdentity.CreateAsManager`. A token the
 * claims cannot be read from is refused (`PERMISSION_UNCONFIRMED`): a Test that
 * cannot say what was granted has not shown that the blueprint can do its job.
 *
 * The claims are read, not verified. That is correct HERE and nowhere else:
 * the token was just issued to us, over TLS, by the endpoint we addressed, in
 * answer to our own credential, and nothing is authorised on it. It is a
 * report on the tenant's configuration. Never reuse this reader to decide who
 * somebody is: that is what `verifyIdToken` is for.
 *
 * The token itself is not kept, returned or logged. The Test calls no Graph
 * API, creates nothing in the tenant, writes no row in Inflect (this module
 * imports no database client) and never calls `markAuthFailure`: an operator
 * pressing Test with a half-pasted secret must not flag the connection.
 *
 * Nothing Microsoft writes is shown to the operator. Each outcome is a fixed
 * sentence of ours, chosen from the status, the RFC 6749 error code and
 * Entra's numeric `error_codes` alone.
 *
 * @module app-layer/integrations/providers/microsoft-agent-365
 */

import { safeFetch } from '@/app-layer/automation/webhook-safety';
import { recordMicrosoftAgent365Validation } from '@/lib/observability/integration-metrics';
import { ENTRA_GUID_SHAPE, WORK_IQ_USER_SCOPE_SHAPE } from '../../config-schema';
import { readCappedJson } from './graph-http';
import { WORK_IQ_CALLBACK_PATH } from './work-iq-flow';
import type {
    ConnectionConfigSchema,
    ConnectionValidationResult,
    IntegrationProvider,
} from '../../types';

export const MICROSOFT_AGENT_365_PROVIDER_ID = 'microsoft-agent-365';

/** The one token host. A constant: no configuration field names a host. */
export { MICROSOFT_LOGIN_ORIGIN } from './graph-http';
import { MICROSOFT_LOGIN_ORIGIN } from './graph-http';

/** The scope Microsoft documents for a blueprint creating agent identities. */
export const GRAPH_DEFAULT_SCOPE = 'https://graph.microsoft.com/.default';

/** The Graph application permission a blueprint principal needs (Graph permissions reference). */
export const CREATE_AS_MANAGER_ROLE = 'AgentIdentity.CreateAsManager';

/** A tenant id and a client id are GUIDs; nothing else reaches a URL or a form body. */
export { ENTRA_GUID_SHAPE };

/** A token answer is small; anything this large is not one. */
const MAX_BODY_BYTES = 64 * 1024;
const TIMEOUT_MS = 10_000;

/**
 * How a Test ended. Closed, and each maps to one sentence an operator can act
 * on (`OPERATOR_MESSAGE`) and to one metric label.
 */
export type MicrosoftAgent365ProbeOutcome =
    | 'VALID'
    | 'CONFIG_INCOMPLETE'
    | 'CONFIG_REFUSED'
    | 'TENANT_NOT_FOUND'
    | 'APP_NOT_FOUND'
    | 'SECRET_INVALID'
    | 'SECRET_EXPIRED'
    | 'WRONG_TENANT'
    | 'WRONG_APP'
    | 'NOT_A_MANAGER'
    | 'PERMISSION_UNCONFIRMED'
    | 'RATE_LIMITED'
    | 'UNREACHABLE'
    | 'UNEXPECTED_RESPONSE';

const OPERATOR_MESSAGE: Record<Exclude<MicrosoftAgent365ProbeOutcome, 'VALID'>, string> = {
    CONFIG_INCOMPLETE: 'Enter the directory (tenant) ID, the blueprint client ID and the client secret.',
    CONFIG_REFUSED:
        'This configuration is not accepted: the directory (tenant) ID and the blueprint client ID '
        + 'must both be GUIDs, as shown in the Microsoft Entra admin center.',
    TENANT_NOT_FOUND: 'Microsoft Entra does not know this directory (tenant) ID. Check it and try again.',
    APP_NOT_FOUND:
        'No application with this client ID exists in this directory. Check the blueprint client ID, '
        + 'or that the blueprint was created in this tenant.',
    SECRET_INVALID: 'Microsoft Entra did not accept this client secret. Check the secret value and enter it again.',
    SECRET_EXPIRED: 'This client secret has expired. Create a new secret for the blueprint and enter it.',
    WRONG_TENANT:
        'Microsoft Entra issued a token for a different directory than the one on this form. '
        + 'Check the directory (tenant) ID.',
    WRONG_APP:
        'Microsoft Entra issued a token for a different application than the one on this form. '
        + 'Check the blueprint client ID.',
    NOT_A_MANAGER:
        'This application can sign in, but it cannot create agent identities: it has not been granted '
        + 'the Microsoft Graph permission AgentIdentity.CreateAsManager. Use an agent identity blueprint, '
        + 'and have an administrator consent to that permission (a365 setup blueprint does both).',
    PERMISSION_UNCONFIRMED:
        'Microsoft Entra answered, but the token did not say which permissions the blueprint holds, '
        + 'so it is not confirmed that it can create agent identities. Try again later.',
    RATE_LIMITED: 'Microsoft Entra is limiting requests. Try again in a minute.',
    UNREACHABLE: 'Could not reach Microsoft Entra. Try again later.',
    UNEXPECTED_RESPONSE: 'Microsoft Entra answered in a way this connection does not recognise. Try again later.',
};

/**
 * Entra's numeric error codes (`error_codes` in the token error body), for
 * CLASSIFICATION only. From Microsoft's AADSTS error reference.
 */
const AADSTS_TENANT_NOT_FOUND: ReadonlySet<number> = new Set([90002, 900023, 90013]);
const AADSTS_APP_NOT_FOUND: ReadonlySet<number> = new Set([700016]);
const AADSTS_SECRET_INVALID: ReadonlySet<number> = new Set([7000215]);
const AADSTS_SECRET_EXPIRED: ReadonlySet<number> = new Set([7000222]);

export class MicrosoftAgent365Provider implements IntegrationProvider {
    readonly id = MICROSOFT_AGENT_365_PROVIDER_ID;
    readonly displayName = 'Microsoft Agent 365';
    readonly description =
        'Your own agent identity blueprint in Microsoft Entra, so that Inflect can give your agents '
        + 'Entra agent identities and they appear in your Microsoft 365 admin center. Connecting it '
        + 'stores the blueprint credential and creates nothing in your tenant.';

    /** EMPTY: this connection runs no compliance check. It holds a credential for agent identities. */
    readonly supportedChecks: string[] = [];

    /** A real token request happens below. */
    readonly liveValidation = true;
    // Nothing in this repo records a Test against a live tenant yet.
    readonly mappingVerifiedBy = null;

    readonly setupGuide =
        'Create an agent identity blueprint in your Microsoft Entra tenant — for example with the '
        + 'Agent 365 CLI, "a365 setup blueprint --no-endpoint" — and have an administrator consent to its '
        + 'Microsoft Graph permission AgentIdentity.CreateAsManager. Then enter your directory (tenant) ID, '
        + 'the blueprint\'s application (client) ID and a client secret for it. Testing the connection '
        + 'asks Microsoft Entra for one token and changes nothing. The secret is encrypted at rest and is '
        + 'never shown again.';

    readonly configSchema: ConnectionConfigSchema = {
        configFields: [
            {
                key: 'tenantId',
                label: 'Directory (tenant) ID',
                type: 'string',
                required: true,
                description: 'Your Microsoft Entra tenant ID (a GUID), from the Entra admin center overview.',
                placeholder: '00000000-0000-0000-0000-000000000000',
            },
            {
                key: 'clientId',
                label: 'Blueprint client ID',
                type: 'string',
                required: true,
                description: 'The application (client) ID of your agent identity blueprint (a GUID).',
                placeholder: '00000000-0000-0000-0000-000000000000',
            },
            {
                key: 'workIqClientId',
                label: 'Work IQ sign-in app client ID',
                type: 'string',
                required: false,
                description:
                    'Optional, for Work IQ tools. The application (client) ID of a web app in your tenant that '
                    + 'members sign in through. Your administrator pre-authorises it on the blueprint. '
                    + `Its redirect URI is ${WORK_IQ_CALLBACK_PATH} on this site.`,
                placeholder: '00000000-0000-0000-0000-000000000000',
            },
            {
                key: 'workIqUserScope',
                label: 'Work IQ sign-in scope',
                type: 'string',
                required: false,
                description:
                    'Optional. The scope the sign-in app requests for the blueprint. Leave empty for '
                    + 'api://<blueprint client ID>/access_agent.',
                placeholder: 'api://00000000-0000-0000-0000-000000000000/access_agent',
            },
        ],
        secretFields: [
            {
                key: 'clientSecret',
                label: 'Client secret',
                type: 'string',
                required: true,
                description:
                    'A client secret of the blueprint. It is encrypted at rest and is never returned by the '
                    + 'API, shown in a message or written to a log line.',
            },
            {
                key: 'workIqClientSecret',
                label: 'Work IQ sign-in app client secret',
                type: 'string',
                required: false,
                description: 'A client secret of the sign-in app above, if you use Work IQ. Encrypted at rest.',
            },
        ],
    };

    async validateConnection(
        config: Record<string, unknown>,
        secrets: Record<string, unknown>,
    ): Promise<ConnectionValidationResult> {
        const outcome = await probeMicrosoftAgent365(config, secrets);
        recordMicrosoftAgent365Validation({ outcome: outcome.toLowerCase() });
        return outcome === 'VALID' ? { valid: true } : { valid: false, error: OPERATOR_MESSAGE[outcome] };
    }
}

/**
 * The Test itself, as an outcome. Exported for the unit tests, which drive it
 * over a faux transport (a mocked `safeFetch`) rather than a mock of this code.
 */
export async function probeMicrosoftAgent365(
    config: Record<string, unknown>,
    secrets: Record<string, unknown>,
): Promise<MicrosoftAgent365ProbeOutcome> {
    const tenantId = typeof config.tenantId === 'string' ? config.tenantId.trim() : '';
    const clientId = typeof config.clientId === 'string' ? config.clientId.trim() : '';
    const clientSecret = typeof secrets.clientSecret === 'string' ? secrets.clientSecret.trim() : '';
    if (!tenantId || !clientId || !clientSecret) return 'CONFIG_INCOMPLETE';

    // Shape BEFORE any request: the tenant id is interpolated into the token
    // URL's path, so nothing but a GUID may reach it.
    if (!ENTRA_GUID_SHAPE.test(tenantId) || !ENTRA_GUID_SHAPE.test(clientId)) return 'CONFIG_REFUSED';
    if (/[\r\n]/.test(clientSecret)) return 'CONFIG_REFUSED';
    // The Work IQ sign-in app is optional; when named, its id is a GUID and its
    // scope one token of the shape Entra accepts (held at save too).
    const workIqClientId = typeof config.workIqClientId === 'string' ? config.workIqClientId.trim() : '';
    if (workIqClientId && !ENTRA_GUID_SHAPE.test(workIqClientId)) return 'CONFIG_REFUSED';
    const workIqUserScope = typeof config.workIqUserScope === 'string' ? config.workIqUserScope.trim() : '';
    if (workIqUserScope && !WORK_IQ_USER_SCOPE_SHAPE.test(workIqUserScope)) return 'CONFIG_REFUSED';

    const issued = await requestBlueprintToken({ tenantId, clientId, clientSecret });
    if (!issued.ok) return issued.outcome;
    const claims = readIssuedTokenClaims(issued.token);
    if (!claims) return 'PERMISSION_UNCONFIRMED';
    if (claims.tenantId?.toLowerCase() !== tenantId.toLowerCase()) return 'WRONG_TENANT';
    if (claims.appId?.toLowerCase() !== clientId.toLowerCase()) return 'WRONG_APP';
    return claims.roles.includes(CREATE_AS_MANAGER_ROLE) ? 'VALID' : 'NOT_A_MANAGER';
}

/** Why a token request gave no token. A subset of the Test's outcomes. */
export type BlueprintTokenRefusal =
    | 'TENANT_NOT_FOUND'
    | 'APP_NOT_FOUND'
    | 'SECRET_INVALID'
    | 'SECRET_EXPIRED'
    | 'RATE_LIMITED'
    | 'UNREACHABLE'
    | 'UNEXPECTED_RESPONSE';

/**
 * The blueprint's own app-only token for Microsoft Graph — the one request the
 * Test makes, and the token Step 2 creates, reads and deletes agent identities
 * with. The caller has already held the tenant and client ids to GUIDs. The
 * token is returned to the caller and never logged; a refusal is classified
 * from codes alone.
 */
export async function requestBlueprintToken(input: {
    tenantId: string;
    clientId: string;
    clientSecret: string;
}): Promise<{ ok: true; token: string } | { ok: false; outcome: BlueprintTokenRefusal }> {
    if (!ENTRA_GUID_SHAPE.test(input.tenantId) || !ENTRA_GUID_SHAPE.test(input.clientId)) {
        // Unreachable for a caller that held the shapes; a refusal rather than a
        // request to a URL built from something else.
        return { ok: false, outcome: 'UNEXPECTED_RESPONSE' };
    }
    let res: Response;
    try {
        res = await safeFetch(`${MICROSOFT_LOGIN_ORIGIN}/${input.tenantId}/oauth2/v2.0/token`, {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
            body: new URLSearchParams({
                grant_type: 'client_credentials',
                client_id: input.clientId,
                client_secret: input.clientSecret,
                scope: GRAPH_DEFAULT_SCOPE,
            }).toString(),
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
    } catch {
        // A refused destination, a DNS failure, a timeout, a reset: none of them
        // says anything about the credential, so none is reported as if it did.
        return { ok: false, outcome: 'UNREACHABLE' };
    }

    const body = await readCappedJson(res, MAX_BODY_BYTES);

    if (res.ok) {
        const token = accessTokenOf(body);
        return token ? { ok: true, token } : { ok: false, outcome: 'UNEXPECTED_RESPONSE' };
    }

    const refuse = (outcome: BlueprintTokenRefusal) => ({ ok: false as const, outcome });
    if (res.status === 429) return refuse('RATE_LIMITED');
    if (res.status >= 500) return refuse('UNREACHABLE');
    const codes = errorCodesOf(body);
    if (codes.some((c) => AADSTS_TENANT_NOT_FOUND.has(c))) return refuse('TENANT_NOT_FOUND');
    if (codes.some((c) => AADSTS_APP_NOT_FOUND.has(c))) return refuse('APP_NOT_FOUND');
    if (codes.some((c) => AADSTS_SECRET_EXPIRED.has(c))) return refuse('SECRET_EXPIRED');
    if (codes.some((c) => AADSTS_SECRET_INVALID.has(c))) return refuse('SECRET_INVALID');
    const error = errorOf(body);
    if (error === 'invalid_client') return refuse('SECRET_INVALID');
    if (error === 'unauthorized_client') return refuse('APP_NOT_FOUND');
    if (res.status === 401) return refuse('SECRET_INVALID');
    return refuse('UNEXPECTED_RESPONSE');
}

/** What the Test reads from a token Entra just issued to us. */
export interface IssuedTokenClaims {
    tenantId: string | null;
    appId: string | null;
    roles: string[];
}

/**
 * The claims of a token Entra has JUST ISSUED TO US, read without verifying
 * its signature. See the module header for why that is right here and must
 * never be reused to decide who somebody is. Null when the token is not a
 * readable JWT (Microsoft does not promise one).
 */
export function readIssuedTokenClaims(token: string): IssuedTokenClaims | null {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    let payload: unknown;
    try {
        payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    } catch {
        return null;
    }
    if (typeof payload !== 'object' || payload === null) return null;
    const p = payload as Record<string, unknown>;
    const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
    // `roles` is absent when no application permission is granted, which is a
    // readable answer (no permission), not an unreadable token.
    const roles = Array.isArray(p.roles) ? p.roles.filter((r): r is string => typeof r === 'string') : [];
    return { tenantId: str(p.tid), appId: str(p.appid) ?? str(p.azp), roles };
}

function field(body: unknown, key: string): unknown {
    return typeof body === 'object' && body !== null ? (body as Record<string, unknown>)[key] : undefined;
}

function accessTokenOf(body: unknown): string | null {
    const token = field(body, 'access_token');
    return typeof token === 'string' && token ? token : null;
}

/** The RFC 6749 error code, for CLASSIFICATION only — never shown or logged. */
function errorOf(body: unknown): string {
    const error = field(body, 'error');
    return typeof error === 'string' ? error : '';
}

/** Entra's numeric AADSTS codes, for CLASSIFICATION only — never shown or logged. */
function errorCodesOf(body: unknown): number[] {
    const codes = field(body, 'error_codes');
    return Array.isArray(codes) ? codes.filter((c): c is number => typeof c === 'number') : [];
}
