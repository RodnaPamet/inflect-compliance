/**
 * /api/mcp — IC's remote MCP (Model Context Protocol) server.
 *
 * A THIN ADAPTER: it speaks the MCP JSON-RPC wire protocol over HTTP and
 * routes every tool/resource call through IC's EXISTING secured chain —
 *   Bearer TenantApiKey (or an RFC 8693 exchanged token, which resolves to
 *   one) → verifyApiKey → registration gate → principal
 *   resolution (the SAME resolveTenantContext a human goes through) →
 *   EFFECTIVE RequestContext (principal ∧ credential) →
 *   (per tool) token audience → live-credential re-check → deny-by-default
 *   exposure → autonomy ceiling → assertPermission / assertCan* — the
 *   SAME gate the equivalent human route uses → enforceApiKeyScope → usecase
 *   (runInTenantContext RLS + its own permission check) → per-domain redaction
 *   → appendAuditEntry.
 * It NEVER queries Prisma directly and NEVER invents an auth path. A second
 * tenant's key sees only its own data because RLS binds `app.tenant_id` from
 * the key's tenant on every usecase transaction.
 *
 * Phase 1 is READ-ONLY (tools + resources). Writes are the Phase-3
 * propose-not-commit surface — no tool here mutates.
 *
 * Transport: streamable HTTP, JSON responses only (no server-initiated SSE —
 * read tools need none). `withApiErrorHandling` gives the observability span,
 * request-id and AppError→HTTP mapping every REST route gets.
 *
 * Rate limiting is TWO budgets, because the default mutation tier keyed on the
 * caller's IP was the wrong unit here: a hosted MCP client calls from its
 * provider's egress addresses, so every customer agent hosted there would have
 * shared one bucket. Before authentication, `MCP_IP_CEILING_LIMIT` bounds what
 * one address can make the key lookup do. After it, `MCP_PER_KEY_LIMIT` is
 * the per-caller budget, keyed on the verified `apiKeyId` and charged per
 * JSON-RPC message, so a batch cannot carry more than a minute's budget.
 *
 * Every read tool call's arguments pass the AI Guard's egress slice before the
 * funnel runs (`assertMcpArgumentsAllowed`) — the slice `runGuardedTool` runs
 * for agents Inflect hosts, which this door used to skip. Propose calls are
 * scanned by the proposal queue itself.
 */
import { NextRequest } from 'next/server';

import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import { traceOperation } from '@/lib/observability/tracing';
import { linkFromMeta } from '@/lib/observability/trace-context';
import { publicBaseUrl } from '@/lib/http/public-base-url';
import { wwwAuthenticateChallenge } from '@/lib/mcp/oauth-metadata';
import { badRequest, isAppError, unauthorized } from '@/lib/errors/types';
import {
    enforceApiKeyRateLimit,
    isRateLimitBypassed,
    MCP_PER_KEY_LIMIT,
    MCP_IP_CEILING_LIMIT,
} from '@/lib/security/rate-limit-middleware';
import {
    completeMcpAuthentication,
    verifyMcpCredential,
    withCurrentAgentStanding,
} from '@/lib/mcp/auth';
import { assertMcpArgumentsAllowed } from '@/lib/mcp/argument-guard';
import {
    admitMcpPayload,
    dispatchMcp,
    httpStatusOf,
    rpcError,
    RpcErrorCode,
    type JsonRpcRequest,
    type JsonRpcResponse,
    type McpHandlers,
} from '@/lib/mcp/protocol';
import { listReadToolDescriptors, runReadTool, McpToolNotFoundError } from '@/lib/mcp/tools/registry';
import { approvedToolDescriptors } from '@/lib/agentic/tool-manifest-store';
import {
    listProposeToolDescriptors,
    runProposeToolAskingUser,
    isProposeTool,
    McpProposeToolNotFoundError,
} from '@/lib/mcp/tools/propose-tools';
import {
    completeMcpResourceArgument,
    listMcpResourceTemplates,
    listMcpResources,
    readMcpResource,
} from '@/lib/mcp/resources';
import { completeMcpPromptArgument, getMcpPrompt, listMcpPrompts } from '@/lib/mcp/prompts';
import { listenFilterOf, openListenBaseline, type SubscriptionSource } from '@/lib/mcp/subscriptions';
import { listenResponse } from '@/lib/mcp/listen-response';
import type { McpInvocation } from '@/lib/mcp/authorize';
import { MAX_OPEN_LISTEN_STREAMS_PER_KEY } from '@/lib/mcp/open-subscriptions';

export const runtime = 'nodejs';

/**
 * A refused credential answers with where to learn how to authenticate
 * (RFC 9728 §5.1, #6120): `WWW-Authenticate: Bearer resource_metadata="…"`.
 */
async function challengingOn401<T>(req: NextRequest, step: () => Promise<T>): Promise<T> {
    try {
        return await step();
    } catch (err) {
        if (isAppError(err) && err.status === 401) {
            err.responseHeaders = { 'WWW-Authenticate': wwwAuthenticateChallenge(publicBaseUrl(req)) };
        }
        throw err;
    }
}

/**
 * POST /api/mcp — the single JSON-RPC endpoint. Auth failures (missing/invalid
 * key, missing `mcp:read` scope) surface as HTTP 401/403 (transport-level).
 * Tool/resource errors surface IN-BAND as JSON-RPC errors (HTTP 200) so the
 * client's MCP session stays intact and no internal detail leaks.
 */
/** The method as a span attribute: the caller writes it, so only a plain name is kept. */
function spanMethodName(method: unknown): string {
    return typeof method === 'string' && /^[A-Za-z0-9_./-]{1,64}$/.test(method) ? method : 'other';
}

export const POST = withApiErrorHandling(async (req: NextRequest) => {
    // Transport-level auth, step one — throws unauthorized/forbidden → HTTP
    // 401/403. Only the credential and its MCP scope: cheap, and enough to know
    // which key to charge. Building the invocation is step two, after the
    // charge (#4205).
    const verified = await challengingOn401(req, () => verifyMcpCredential(req));

    // ── The per-key budget, charged per MESSAGE, before any work ────────────
    //
    // The bucket is the VERIFIED key, not anything the caller can vary. Every
    // `/api/mcp` caller presents an API key (an exchanged token resolves to its
    // issuing key), so a missing id is a broken invariant, refused rather than
    // pooled into a shared bucket.
    //
    // Charged BEFORE the invocation is built, because building it sends a live
    // `tools/list` to every external connection the agent has grants on. A key
    // over its budget used to drive those calls on every request before its
    // 429. A malformed request is charged too, one unit, because it is still a
    // request: it used to cost nothing (#4205).
    const charge = (units: number): Response | undefined => {
        if (isRateLimitBypassed()) return undefined;
        const apiKeyId = verified.keyCtx.apiKeyId;
        if (!apiKeyId) {
            throw unauthorized('MCP requires a Bearer TenantApiKey');
        }
        return enforceApiKeyRateLimit({
            scope: 'mcp-api-key',
            config: MCP_PER_KEY_LIMIT,
            apiKeyId,
            units,
        }).response;
    };

    let payload: unknown;
    try {
        payload = await req.json();
    } catch {
        return (
            charge(1) ??
            jsonResponse(rpcError(null, RpcErrorCode.ParseError, 'Invalid JSON'), { status: 400 })
        );
    }

    // Which protocol era the body speaks, and whether a stateless (2026-07-28)
    // body may go on: one message, a served version, headers that mirror the
    // body (#6119). Checked before any work, and charged one unit like any
    // other malformed request. A handshake-era body passes through untouched.
    const admitted = admitMcpPayload(payload, req.headers);
    if (!admitted.ok) {
        return charge(1) ?? jsonResponse(admitted.body, { status: admitted.status });
    }

    // JSON-RPC allows a single request or a batch (array).
    const requests = admitted.requests;

    // A batch larger than the whole budget could never fit, so it is refused
    // as a malformed request rather than told to retry. An empty batch is
    // malformed too: JSON-RPC 2.0 answers it with one Invalid Request error.
    // Each costs one unit.
    if (requests.length === 0 || requests.length > MCP_PER_KEY_LIMIT.maxAttempts) {
        const message =
            requests.length === 0
                ? 'An empty batch is not a valid request.'
                : `Batch of ${requests.length} messages exceeds the limit of ` +
                  `${MCP_PER_KEY_LIMIT.maxAttempts} per minute per API key; send smaller batches.`;
        return (
            charge(1) ??
            jsonResponse(rpcError(null, RpcErrorCode.InvalidRequest, message), { status: 400 })
        );
    }

    const limited = charge(requests.length);
    if (limited) return limited;

    // Transport-level auth, step two: the registration gate and the invocation.
    //
    // `invocation` carries everything one tool call is authorized against: the
    // EFFECTIVE context (the principal's authority intersected with the
    // credential's scopes), the principal's own permissions, the registered
    // agent, and that agent's deny-by-default tool allowlist. It is built once
    // per HTTP request and passed down, so a tool cannot construct its own —
    // which is what makes "no tool self-authorizes" a structural property
    // rather than a convention.
    const { invocation } = await challengingOn401(req, () => completeMcpAuthentication(verified));

    const listOfferedTools = () =>
        approvedToolDescriptors(invocation.ctx.tenantId, [
            ...listReadToolDescriptors(invocation),
            ...listProposeToolDescriptors(invocation),
        ]);
    const offeredToolNames = async () =>
        new Set((await listOfferedTools()).map((t) => t.name));

    const handlers: McpHandlers = {
        // The catalogue is filtered TWICE and the second filter is the newer
        // one: first to what this agent is granted and its principal may see,
        // then to the tools whose DEFINITION this tenant has approved. The
        // second is where tool poisoning is stopped, because `tools/list` is
        // where a description is delivered into the model's context — it does
        // its work there whether or not that tool is ever called. See
        // `approvedToolDescriptors`.
        listTools: listOfferedTools,
        // Read tools and propose (write-proposal) tools share the endpoint. Read
        // tools require the resource scope; propose tools additionally require
        // the mcp:propose capability. A propose tool NEVER creates a record — it
        // queues a human-approved proposal.
        //
        // A read's arguments are guarded after the gate and before the read
        // runs: `beforeRun` is called once the tool has resolved and passed
        // `authorizeToolCall` (#4205). A propose call is not scanned here: the
        // queue scans the proposed content itself and quarantines a non-clean
        // item as a row a reviewer sees (see `assertMcpArgumentsAllowed`).
        callTool: async (name, args, elicitation) => {
            if (isProposeTool(name)) {
                return runProposeToolAskingUser(invocation, name, args, elicitation);
            }
            return runReadTool(invocation, name, args, {
                beforeRun: () => assertMcpArgumentsAllowed(invocation.ctx, name, args),
            });
        },
        // Resources take the INVOCATION, not a bare ctx. Until this change they
        // were the one door into `/api/mcp` that skipped the shared gate: scope
        // enforcement only, no audit row on refusal, no audience, no ceiling.
        listResources: () => listMcpResources(invocation),
        readResource: (uri) => readMcpResource(invocation, uri),
        // Templates and completion (#6121) take the invocation too, and the
        // resources gate: they name only what `resources/list` already names.
        listResourceTemplates: () => listMcpResourceTemplates(invocation),
        complete: async (request) => {
            const answer =
                (await completeMcpResourceArgument(invocation, request)) ??
                (await completeMcpPromptArgument(invocation, request));
            if (!answer) throw badRequest('Unknown completion reference');
            return answer;
        },
        // Prompts (#6121) are offered only with their tools: the names come
        // from the SAME filtered list `tools/list` answers, so a prompt never
        // plans a call this caller would be refused.
        listensForChanges: true,
        listPrompts: async () => listMcpPrompts(await offeredToolNames()),
        getPrompt: async (name, args) =>
            getMcpPrompt(invocation, name, args, await offeredToolNames()),
    };

    // `subscriptions/listen` (#6121) is the one request answered with a stream
    // rather than a JSON body, so it is answered here, not by the dispatch. Only
    // a stateless body names it: a handshake client has no listen stream.
    if (admitted.modern && (requests[0] as JsonRpcRequest)?.method === 'subscriptions/listen') {
        return answerListen(requests[0] as JsonRpcRequest, invocation, req.signal);
    }

    const responses: JsonRpcResponse[] = [];

    for (const raw of requests) {
        const request = raw as JsonRpcRequest;
        const id = request?.id ?? null;
        try {
            // One span per message, LINKED to the trace its `params._meta`
            // names, if any (#6118). The request's own parent is its header's.
            const link = linkFromMeta(request?.params);
            const response = await traceOperation(
                'mcp.message',
                { 'mcp.method.name': spanMethodName(request?.method) },
                () => dispatchMcp(request, handlers),
                link ? [link] : undefined,
            );
            if (response !== null) responses.push(response);
        } catch (err) {
            responses.push(toRpcError(id, err));
        }
    }

    // All notifications → 202 with no body.
    if (responses.length === 0) {
        return new Response(null, { status: 202 });
    }

    if (admitted.batch) return jsonResponse(responses);
    return jsonResponse(responses[0], { status: httpStatusOf(responses[0], admitted.modern) });
}, {
    // The pre-authentication ceiling, in its own scope: MCP traffic no longer
    // shares the `api-mutation` bucket every other route called from the same
    // address draws on. See `MCP_IP_CEILING_LIMIT` for the sizing.
    rateLimit: { config: MCP_IP_CEILING_LIMIT, scope: 'mcp-ip' },
});

/**
 * GET /api/mcp — no standalone SSE stream. The 2026-07-28 revision replaced it
 * with `subscriptions/listen`, a POST answered with a stream (#6121), and a
 * handshake-era client is offered no notifications. Return 405 per the
 * streamable HTTP transport's optional-GET semantics.
 */
export function GET() {
    return jsonResponse(
        { error: 'method_not_allowed', message: 'MCP requests use POST' },
        { status: 405 },
    );
}

/**
 * Open a `subscriptions/listen` stream, or answer why not as JSON.
 *
 * The baseline is read BEFORE the stream opens, through the same gated resource
 * callbacks every later poll uses, so a key refused resources is refused here
 * with the gate's own error and an audit row, and no stream is opened for it.
 * Each read asks the agent's standing again, because the stream outlives the
 * request that resolved it.
 */
async function answerListen(
    request: JsonRpcRequest,
    invocation: McpInvocation,
    signal: AbortSignal,
): Promise<Response> {
    const id = request.id ?? null;
    const filter = listenFilterOf(request.params);
    if (!filter) {
        return jsonResponse(rpcError(id, RpcErrorCode.InvalidParams, 'Invalid notification filter'), {
            status: 400,
        });
    }
    const source: SubscriptionSource = {
        listResourceUris: async () =>
            (await listMcpResources(await withCurrentAgentStanding(invocation))).map((r) => r.uri),
        readResourceText: async (uri) =>
            (await readMcpResource(await withCurrentAgentStanding(invocation), uri)).contents
                .map((c) => c.text)
                .join('\n'),
    };
    let baseline;
    try {
        baseline = await openListenBaseline(filter, source);
    } catch (err) {
        const response = toRpcError(id, err);
        return jsonResponse(response, { status: httpStatusOf(response, true) });
    }
    const stream = listenResponse({
        id,
        apiKeyId: invocation.ctx.apiKeyId ?? '',
        baseline,
        source,
        requestSignal: signal,
        toRpcError: (err) => toRpcError(id, err),
    });
    if (stream) return stream;
    return jsonResponse(
        rpcError(
            id,
            RpcErrorCode.InvalidRequest,
            `This key already holds ${MAX_OPEN_LISTEN_STREAMS_PER_KEY} open subscriptions; close one first.`,
        ),
        { status: 429 },
    );
}

/**
 * Map a thrown error to a JSON-RPC error, preserving the request id and never
 * leaking internals. AppErrors (unauthorized/forbidden/badRequest) carry a
 * safe public message; anything else collapses to a generic InternalError.
 */
function toRpcError(id: JsonRpcRequest['id'], err: unknown): JsonRpcResponse {
    if (err instanceof McpToolNotFoundError || err instanceof McpProposeToolNotFoundError) {
        return rpcError(id ?? null, RpcErrorCode.MethodNotFound, err.message);
    }
    if (isAppError(err)) {
        // forbidden/badRequest/unauthorized messages are caller-safe by design.
        const code =
            err.status === 400 ? RpcErrorCode.InvalidParams : RpcErrorCode.InvalidRequest;
        return rpcError(id ?? null, code, err.message);
    }
    return rpcError(id ?? null, RpcErrorCode.InternalError, 'Internal error');
}
