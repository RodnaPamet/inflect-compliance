/**
 * The Agent 365 observability service, as Step 3b of
 * docs/microsoft-agent-365-integration-design.md speaks it: the agent
 * identity's own token (two hops through the blueprint), the tenant's
 * eligibility, and one OTLP/HTTP JSON trace export.
 *
 * Three rules hold here and are each one careless edit from being undone:
 *
 *   - **Fixed hosts.** Entra's token endpoint and `agent365.svc.cloud.microsoft`
 *     are constants. No connection field names a host, and every path segment
 *     built from data is held to a GUID first.
 *   - **A 200 is not ingestion.** The service answers 200 and then says, per
 *     sink, whether it routed the spans. `classifyExportResponse` reads that
 *     answer; a body it cannot read is UNREADABLE_RESPONSE, never success.
 *   - **Nothing from Microsoft is shown or stored as text.** Refusals are
 *     reduced to Inflect's own codes; a sink's reason is kept only when it is a
 *     short snake_case token, which is what the service sends
 *     (`tenant_not_licensed`), and never as free text.
 *
 * The tokens are returned to the caller and never logged.
 *
 * @module app-layer/integrations/providers/microsoft-agent-365/observability
 */
import { safeFetch } from '@/app-layer/automation/webhook-safety';
import { ENTRA_GUID_SHAPE } from '../../config-schema';
import { MICROSOFT_LOGIN_ORIGIN, readCappedJson } from './graph-http';

/** The Agent 365 observability service. */
export const AGENT365_OBSERVABILITY_ORIGIN = 'https://agent365.svc.cloud.microsoft';

/** The observability service's application id: the audience of the final token. */
export const AGENT365_OBSERVABILITY_APP_ID = '9b975845-388f-4429-889e-eab1ef63949c';

/** The token-exchange audience the blueprint's first-hop token is for. */
const TOKEN_EXCHANGE_SCOPE = 'api://AzureADTokenExchange/.default';

const TIMEOUT_MS = 15_000;
const MAX_BODY_BYTES = 256 * 1024;

/** Retry later: nothing was decided about the credential or the tenant. */
export type TransientFailure = 'RATE_LIMITED' | 'UNREACHABLE' | 'SERVICE_UNAVAILABLE';

export type ObservabilityTokenResult =
    | { ok: true; token: string }
    | { ok: false; transient: TransientFailure }
    | {
          ok: false;
          refusal:
              | 'BLUEPRINT_TOKEN_REFUSED'
              | 'AGENT_TOKEN_REFUSED'
              | 'TOKEN_NOT_FOR_THE_SERVICE'
              | 'TOKEN_NOT_FOR_THIS_AGENT'
              | 'UNEXPECTED_RESPONSE';
      };

/**
 * The agent identity's app-only token for the observability service.
 *
 * Hop 1: the blueprint, with its secret, asks for a token-exchange token whose
 * `fmi_path` names the agent identity. Hop 2: the agent identity presents it as
 * its client assertion and asks for the observability audience. The final
 * token is held to that audience, to app-only (no `scp`), to this agent and to
 * this tenant before it is used, because a token we did not ask for must not be
 * the one we send.
 */
export async function requestAgentObservabilityToken(input: {
    entraTenantId: string;
    blueprintAppId: string;
    clientSecret: string;
    agentAppId: string;
}): Promise<ObservabilityTokenResult> {
    if (![input.entraTenantId, input.blueprintAppId, input.agentAppId].every((v) => ENTRA_GUID_SHAPE.test(v))) {
        return { ok: false, refusal: 'UNEXPECTED_RESPONSE' };
    }
    const url = `${MICROSOFT_LOGIN_ORIGIN}/${input.entraTenantId}/oauth2/v2.0/token`;

    const first = await tokenRequest(url, {
        grant_type: 'client_credentials',
        client_id: input.blueprintAppId,
        client_secret: input.clientSecret,
        scope: TOKEN_EXCHANGE_SCOPE,
        fmi_path: input.agentAppId,
        client_info: '2',
    });
    if (!first.ok) return 'transient' in first ? first : { ok: false, refusal: 'BLUEPRINT_TOKEN_REFUSED' };

    const second = await tokenRequest(url, {
        grant_type: 'client_credentials',
        client_id: input.agentAppId,
        client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
        client_assertion: first.token,
        scope: `${AGENT365_OBSERVABILITY_APP_ID}/.default`,
    });
    if (!second.ok) return 'transient' in second ? second : { ok: false, refusal: 'AGENT_TOKEN_REFUSED' };

    const claims = readOwnTokenClaims(second.token);
    if (!claims) return { ok: false, refusal: 'UNEXPECTED_RESPONSE' };
    const audiences = new Set([AGENT365_OBSERVABILITY_APP_ID, `api://${AGENT365_OBSERVABILITY_APP_ID}`]);
    if (!claims.aud || !audiences.has(claims.aud.toLowerCase()) || claims.scp !== null) {
        return { ok: false, refusal: 'TOKEN_NOT_FOR_THE_SERVICE' };
    }
    if (
        claims.appId?.toLowerCase() !== input.agentAppId.toLowerCase()
        || claims.tid?.toLowerCase() !== input.entraTenantId.toLowerCase()
    ) {
        return { ok: false, refusal: 'TOKEN_NOT_FOR_THIS_AGENT' };
    }
    return { ok: true, token: second.token };
}

async function tokenRequest(
    url: string,
    form: Record<string, string>,
): Promise<{ ok: true; token: string } | { ok: false; transient: TransientFailure } | { ok: false; refused: true }> {
    const res = await send(url, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams(form).toString(),
    });
    if (!res) return { ok: false, transient: 'UNREACHABLE' };
    const body = await readCappedJson(res, 64 * 1024);
    if (res.ok) {
        const token = field(body, 'access_token');
        return typeof token === 'string' && token ? { ok: true, token } : { ok: false, refused: true };
    }
    if (res.status === 429) return { ok: false, transient: 'RATE_LIMITED' };
    if (res.status >= 500) return { ok: false, transient: 'UNREACHABLE' };
    return { ok: false, refused: true };
}

/**
 * The claims of a token Entra has JUST ISSUED TO US, read without verifying the
 * signature: it came over TLS from Entra in answer to our own request, and is
 * read only to refuse sending it somewhere it was not meant for. Never reuse
 * this to decide who somebody else is.
 */
function readOwnTokenClaims(
    token: string,
): { aud: string | null; scp: string | null; appId: string | null; tid: string | null } | null {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    try {
        const p = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>;
        const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
        const aud = Array.isArray(p.aud) ? str(p.aud[0]) : str(p.aud);
        return { aud, scp: str(p.scp), appId: str(p.appid) ?? str(p.azp), tid: str(p.tid) };
    } catch {
        return null;
    }
}

export type EligibilityResult =
    | { ok: true; enabled: boolean }
    | { ok: false; transient: TransientFailure }
    | { ok: false; refusal: 'SERVICE_REFUSED' | 'MISSING_OTELWRITE_ROLE' | 'UNEXPECTED_RESPONSE' };

/**
 * Whether the tenant may receive Agent 365 telemetry at all. A 503 is "ask
 * again", never "no": reading it as `enabled: false` would settle a run as not
 * eligible on a bad minute.
 */
export async function readObservabilityEligibility(token: string, entraTenantId: string): Promise<EligibilityResult> {
    if (!ENTRA_GUID_SHAPE.test(entraTenantId)) return { ok: false, refusal: 'UNEXPECTED_RESPONSE' };
    const res = await send(
        `${AGENT365_OBSERVABILITY_ORIGIN}/observabilityService/tenants/${entraTenantId}/eligibility?api-version=1`,
        { method: 'GET', headers: serviceHeaders(token, entraTenantId) },
    );
    if (!res) return { ok: false, transient: 'UNREACHABLE' };
    const body = await readCappedJson(res, 16 * 1024);
    if (res.ok) {
        const enabled = field(body, 'enabled');
        return typeof enabled === 'boolean' ? { ok: true, enabled } : { ok: false, refusal: 'UNEXPECTED_RESPONSE' };
    }
    return httpFailure(res.status, body);
}

/** How one trace export ended. */
export type ExportResult =
    | { kind: 'SENT'; routedSpanCount: number; correlationId: string | null }
    | { kind: 'REJECTED'; reason: string; correlationId: string | null }
    | { kind: 'NOT_ROUTED'; reason: string; correlationId: string | null }
    | { kind: 'REFUSED'; reason: 'SERVICE_REFUSED' | 'MISSING_OTELWRITE_ROLE' | 'UNEXPECTED_RESPONSE' }
    | { kind: 'TRANSIENT'; reason: TransientFailure };

/** POST one OTLP/HTTP JSON request for the agent identity. */
export async function postAgentTraces(input: {
    token: string;
    entraTenantId: string;
    agentAppId: string;
    body: string;
    spanCount: number;
}): Promise<ExportResult> {
    if (!ENTRA_GUID_SHAPE.test(input.entraTenantId) || !ENTRA_GUID_SHAPE.test(input.agentAppId)) {
        return { kind: 'REFUSED', reason: 'UNEXPECTED_RESPONSE' };
    }
    const res = await send(
        `${AGENT365_OBSERVABILITY_ORIGIN}/observabilityService/tenants/${input.entraTenantId}/otlp/agents/${input.agentAppId}/traces?api-version=1`,
        {
            method: 'POST',
            headers: { ...serviceHeaders(input.token, input.entraTenantId), 'content-type': 'application/json' },
            body: input.body,
        },
    );
    if (!res) return { kind: 'TRANSIENT', reason: 'UNREACHABLE' };
    const correlationId = correlationOf(res);
    const body = await readCappedJson(res, MAX_BODY_BYTES);
    if (res.ok) return { ...classifyExportResponse(body, input.spanCount), correlationId } as ExportResult;
    if (res.status === 400 || res.status === 413 || res.status === 422) {
        return { kind: 'REJECTED', reason: res.status === 413 ? 'TOO_LARGE' : 'BAD_REQUEST', correlationId };
    }
    const failure = httpFailure(res.status, body);
    return 'transient' in failure
        ? { kind: 'TRANSIENT', reason: failure.transient }
        : { kind: 'REFUSED', reason: failure.refusal };
}

/**
 * The service's 200 answer, read for what it says about each sink. Rejected
 * anywhere is REJECTED; otherwise at least one sink that sent is SENT; a body
 * in which no sink sent is NOT_ROUTED (the tenant is not licensed or routes
 * nowhere). An answer with no readable sink is UNREADABLE_RESPONSE, rejected
 * rather than assumed.
 */
export function classifyExportResponse(
    body: unknown,
    spanCount: number,
): { kind: 'SENT'; routedSpanCount: number } | { kind: 'REJECTED' | 'NOT_ROUTED'; reason: string } {
    const partial = field(body, 'partialSuccess');
    const rejectedSpans = Number(field(partial, 'rejectedSpans') ?? 0);
    if (Number.isFinite(rejectedSpans) && rejectedSpans > 0) return { kind: 'REJECTED', reason: 'SPANS_REJECTED' };

    const results = field(body, 'results');
    const statuses: { status: string; reason: string | null }[] = [];
    if (Array.isArray(results)) {
        for (const r of results) {
            const sinks = field(r, 'sinks');
            if (typeof sinks !== 'object' || sinks === null) continue;
            for (const sink of Object.values(sinks as Record<string, unknown>)) {
                const status = field(sink, 'status');
                if (typeof status === 'string') statuses.push({ status: status.toLowerCase(), reason: codeOf(field(sink, 'reason')) });
            }
        }
    }
    if (statuses.length === 0) return { kind: 'REJECTED', reason: 'UNREADABLE_RESPONSE' };
    const rejected = statuses.find((s) => s.status === 'rejected');
    if (rejected) return { kind: 'REJECTED', reason: rejected.reason ?? 'SINK_REJECTED' };
    if (statuses.some((s) => s.status === 'sent')) return { kind: 'SENT', routedSpanCount: spanCount };
    const notRouted = statuses.find((s) => s.status === 'not_routed');
    return { kind: 'NOT_ROUTED', reason: notRouted?.reason ?? 'NOT_ROUTED' };
}

function httpFailure(
    status: number,
    body: unknown,
): { ok: false; transient: TransientFailure } | { ok: false; refusal: 'SERVICE_REFUSED' | 'MISSING_OTELWRITE_ROLE' | 'UNEXPECTED_RESPONSE' } {
    if (status === 429) return { ok: false, transient: 'RATE_LIMITED' };
    if (status === 503) return { ok: false, transient: 'SERVICE_UNAVAILABLE' };
    if (status >= 500) return { ok: false, transient: 'UNREACHABLE' };
    if (status === 403 && JSON.stringify(body ?? '').includes('insufficient_scope')) {
        return { ok: false, refusal: 'MISSING_OTELWRITE_ROLE' };
    }
    if (status === 401 || status === 403 || status === 404) return { ok: false, refusal: 'SERVICE_REFUSED' };
    return { ok: false, refusal: 'UNEXPECTED_RESPONSE' };
}

function serviceHeaders(token: string, entraTenantId: string): Record<string, string> {
    return { authorization: `Bearer ${token}`, accept: 'application/json', 'x-ms-tenant-id': entraTenantId };
}

/** A sink reason kept only as a short snake_case code, never as free text. */
function codeOf(value: unknown): string | null {
    return typeof value === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(value) ? value.toUpperCase() : null;
}

/** Microsoft's request id, for a support ticket; kept only when GUID-shaped. */
function correlationOf(res: Response): string | null {
    for (const name of ['x-ms-correlation-id', 'request-id', 'x-ms-request-id']) {
        const v = res.headers.get(name)?.trim() ?? '';
        if (ENTRA_GUID_SHAPE.test(v)) return v.toLowerCase();
    }
    return null;
}

async function send(url: string, init: RequestInit): Promise<Response | null> {
    try {
        return await safeFetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
        return null;
    }
}

function field(body: unknown, key: string): unknown {
    return typeof body === 'object' && body !== null ? (body as Record<string, unknown>)[key] : undefined;
}
