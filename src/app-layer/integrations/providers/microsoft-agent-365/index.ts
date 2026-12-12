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
import { ENTRA_GUID_SHAPE } from '../../config-schema';
import type {
    ConnectionConfigSchema,
    ConnectionValidationResult,
    IntegrationProvider,
} from '../../types';

export const MICROSOFT_AGENT_365_PROVIDER_ID = 'microsoft-agent-365';

/** The one token host. A constant: no configuration field names a host. */
export const MICROSOFT_LOGIN_ORIGIN = 'https://login.microsoftonline.com';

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

    let res: Response;
    try {
        res = await safeFetch(`${MICROSOFT_LOGIN_ORIGIN}/${tenantId}/oauth2/v2.0/token`, {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
            body: new URLSearchParams({
                grant_type: 'client_credentials',
                client_id: clientId,
                client_secret: clientSecret,
                scope: GRAPH_DEFAULT_SCOPE,
            }).toString(),
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
    } catch {
        // A refused destination, a DNS failure, a timeout, a reset: none of them
        // says anything about the credential, so none is reported as if it did.
        return 'UNREACHABLE';
    }

    const body = await readCappedJson(res);

    if (res.ok) {
        const token = accessTokenOf(body);
        if (!token) return 'UNEXPECTED_RESPONSE';
        const claims = readIssuedTokenClaims(token);
        if (!claims) return 'PERMISSION_UNCONFIRMED';
        if (claims.tenantId?.toLowerCase() !== tenantId.toLowerCase()) return 'WRONG_TENANT';
        if (claims.appId?.toLowerCase() !== clientId.toLowerCase()) return 'WRONG_APP';
        return claims.roles.includes(CREATE_AS_MANAGER_ROLE) ? 'VALID' : 'NOT_A_MANAGER';
    }

    if (res.status === 429) return 'RATE_LIMITED';
    if (res.status >= 500) return 'UNREACHABLE';
    const codes = errorCodesOf(body);
    if (codes.some((c) => AADSTS_TENANT_NOT_FOUND.has(c))) return 'TENANT_NOT_FOUND';
    if (codes.some((c) => AADSTS_APP_NOT_FOUND.has(c))) return 'APP_NOT_FOUND';
    if (codes.some((c) => AADSTS_SECRET_EXPIRED.has(c))) return 'SECRET_EXPIRED';
    if (codes.some((c) => AADSTS_SECRET_INVALID.has(c))) return 'SECRET_INVALID';
    const error = errorOf(body);
    if (error === 'invalid_client') return 'SECRET_INVALID';
    if (error === 'unauthorized_client') return 'APP_NOT_FOUND';
    if (res.status === 401) return 'SECRET_INVALID';
    return 'UNEXPECTED_RESPONSE';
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

/**
 * The body as JSON, or null — read through a byte cap that STOPS at the cap,
 * never `res.json()`, which has buffered the whole body before anything could
 * measure it.
 */
async function readCappedJson(res: Response): Promise<unknown> {
    const declared = Number(res.headers.get('content-length') ?? '');
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
        await res.body?.cancel().catch(() => undefined);
        return null;
    }
    const stream = res.body;
    if (!stream) return null;
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let total = 0;
    let text = '';
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > MAX_BODY_BYTES) {
                await reader.cancel().catch(() => undefined);
                return null;
            }
            text += decoder.decode(value, { stream: true });
        }
        text += decoder.decode();
        return JSON.parse(text) as unknown;
    } catch {
        return null;
    }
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
