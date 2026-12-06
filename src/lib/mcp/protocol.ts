/**
 * MCP wire protocol — JSON-RPC 2.0 over streamable HTTP.
 *
 * We implement the Model Context Protocol wire format DIRECTLY rather than
 * pulling in `@modelcontextprotocol/sdk`, for two reasons:
 *   1. The SDK's `StreamableHTTPServerTransport` is built around Node's
 *      `http.IncomingMessage` / `ServerResponse`; Next.js App Router route
 *      handlers speak the Web `Request` / `Response` API. Bridging the two is
 *      fragile and would fight the framework.
 *   2. "Thin adapter" is the whole design ethos of IC's MCP server — a small,
 *      auditable JSON-RPC handler that we fully control keeps every tool call
 *      on the existing TenantApiKey → RLS → permission → usecase → audit chain
 *      with no hidden transport behaviour.
 *
 * This module is PURE protocol: JSON-RPC framing + MCP method dispatch. It
 * knows nothing about auth, tenants, or tools — the route wires those in via
 * the `McpHandlers` callbacks. For a read/propose tool server there are no
 * server-initiated messages, so every request gets a single JSON response
 * (`application/json`); the SSE branch of streamable HTTP is unnecessary.
 */

/**
 * The HANDSHAKE revisions this server understands, newest first: the ones a
 * client reaches through `initialize`. `LATEST_PROTOCOL_VERSION` is the newest
 * of them, which is what `initialize` answers with when the client asks for one
 * it does not know.
 */
export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2024-11-05'] as const;
export const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

/**
 * The STATELESS revisions (#6119): no handshake, no session. Every request
 * names its version and capabilities in `params._meta`, and every POST carries
 * one message with headers that mirror it. See `admitMcpPayload`.
 */
export const MODERN_PROTOCOL_VERSIONS = ['2026-07-28'] as const;

/** Every revision this server serves, newest first: what `server/discover` and `-32022` list. */
export const ALL_PROTOCOL_VERSIONS: readonly string[] = [
    ...MODERN_PROTOCOL_VERSIONS,
    ...SUPPORTED_PROTOCOL_VERSIONS,
];

/**
 * Handshake revisions that exist, whether or not this server serves them. A
 * `MCP-Protocol-Version` header naming one of these, with no `_meta` version in
 * the body, is a handshake-era client: 2025-06-18 introduced the header, and its
 * clients send it on every request after `initialize`.
 */
const HANDSHAKE_ERA_VERSIONS: readonly string[] = [
    '2024-11-05',
    '2025-03-26',
    '2025-06-18',
    '2025-11-25',
];

/** The reserved `_meta` keys of a stateless request and result. */
export const META_PROTOCOL_VERSION = 'io.modelcontextprotocol/protocolVersion';
export const META_SERVER_INFO = 'io.modelcontextprotocol/serverInfo';

const SERVER_INSTRUCTIONS =
    'IC compliance MCP server. Read-only tenant-inspection tools. ' +
    'All results are scoped to the authenticated tenant. This server ' +
    'never mutates data directly — any write capability is a human-approved proposal.';

/**
 * What this server offers, derived from the handlers the route supplies, so an
 * endpoint advertises only the methods it answers: the Entra endpoints supply
 * no templates or completion, and say so by omitting them.
 */
export function serverCapabilitiesFor(
    handlers: McpHandlers,
    era: 'handshake' | 'stateless' = 'handshake',
): Record<string, unknown> {
    // Change notifications exist only on the stateless `subscriptions/listen`
    // stream (#6121); a handshake client has no `resources/subscribe` here, so
    // it is never told there is one.
    const notifies = era === 'stateless' && handlers.listensForChanges === true;
    return {
        tools: {},
        resources: notifies ? { subscribe: true, listChanged: true } : {},
        ...(handlers.listPrompts ? { prompts: {} } : {}),
        ...(handlers.complete ? { completions: {} } : {}),
    };
}

export const SERVER_INFO = {
    name: 'inflect-compliance-mcp',
    version: '1.0.0',
} as const;

// ─── JSON-RPC 2.0 types ───

export type JsonRpcId = string | number | null;

export interface JsonRpcRequest {
    jsonrpc: '2.0';
    id?: JsonRpcId;
    method: string;
    params?: unknown;
}

export interface JsonRpcSuccess {
    jsonrpc: '2.0';
    id: JsonRpcId;
    result: unknown;
}

export interface JsonRpcError {
    jsonrpc: '2.0';
    id: JsonRpcId;
    error: { code: number; message: string; data?: unknown };
}

export type JsonRpcResponse = JsonRpcSuccess | JsonRpcError;

/** Standard JSON-RPC + MCP error codes. */
export const RpcErrorCode = {
    ParseError: -32700,
    InvalidRequest: -32600,
    MethodNotFound: -32601,
    InvalidParams: -32602,
    InternalError: -32603,
    /** 2026-07-28: the mirrored headers are missing, malformed or disagree with the body. */
    HeaderMismatch: -32020,
    /** 2026-07-28: the request needs a client capability it did not declare. */
    MissingRequiredClientCapability: -32021,
    /** 2026-07-28: the request's protocol version is not one this server serves. */
    UnsupportedProtocolVersion: -32022,
} as const;

export function rpcSuccess(id: JsonRpcId, result: unknown): JsonRpcSuccess {
    return { jsonrpc: '2.0', id, result };
}

export function rpcError(
    id: JsonRpcId,
    code: number,
    message: string,
    data?: unknown,
): JsonRpcError {
    return {
        jsonrpc: '2.0',
        id,
        error: { code, message, ...(data !== undefined ? { data } : {}) },
    };
}

// ─── MCP tool / resource shapes ───

export interface McpToolDescriptor {
    name: string;
    description: string;
    /** JSON Schema for the tool's arguments (draft-07 subset). */
    inputSchema: Record<string, unknown>;
    /** JSON Schema of the tool's `structuredContent` (#6116); our own tools only. */
    outputSchema?: Record<string, unknown>;
    /**
     * MCP tool annotations, as the server declared them — `readOnlyHint`,
     * `destructiveHint`, `idempotentHint`, `openWorldHint`.
     *
     * Kept rather than dropped because the subsystem that governs external
     * WRITES turns on exactly one question: is this tool a write? MCP has a
     * declared answer and this client discarded it at the boundary, so the
     * field could not be pinned — and a server could flip `readOnlyHint` from
     * true to false and produce an IDENTICAL manifest hash.
     *
     * Advisory by the spec's own words, and treated as such: it is ATTESTED,
     * never trusted. Measured 2026-09-26 against Microsoft's Entra MCP server,
     * whose three tools all declare `readOnlyHint: true`.
     */
    annotations?: Record<string, unknown>;
}

export interface McpResourceDescriptor {
    uri: string;
    name: string;
    description?: string;
    mimeType?: string;
}

/** A tool result — MCP `content` blocks. IC tools always return one text block
 *  carrying a JSON-serialised structured result the agent can reason over. */
export interface McpToolResult {
    content: Array<{ type: 'text'; text: string }>;
    /**
     * The same result as an object conforming to the tool's `outputSchema`
     * (#6116). Sent only to a direct `/api/mcp` caller; see `tool-output-schemas.ts`.
     */
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
}

/** A prompt as `prompts/list` describes it (#6121). */
export interface McpPromptDescriptor {
    name: string;
    title?: string;
    description?: string;
    arguments?: Array<{ name: string; description?: string; required?: boolean }>;
}

/** `prompts/get`'s answer: the messages a client sends its model. */
export interface McpPromptResult {
    description?: string;
    messages: Array<{ role: 'user' | 'assistant'; content: { type: 'text'; text: string } }>;
}

/** A parameterised resource (`resources/templates/list`, #6121): an RFC 6570 level-1 URI template. */
export interface McpResourceTemplate {
    uriTemplate: string;
    name: string;
    description?: string;
    mimeType?: string;
}

/** What `completion/complete` is asked to complete: a template's or a prompt's argument. */
export type McpCompletionRef =
    | { type: 'ref/resource'; uri: string }
    | { type: 'ref/prompt'; name: string };

export interface McpCompletionRequest {
    ref: McpCompletionRef;
    argument: { name: string; value: string };
    /** Arguments already chosen, for an argument whose values depend on another's. */
    context?: { arguments?: Record<string, string> };
}

/** The most values one completion answer carries, as the specification caps it. */
export const MCP_COMPLETION_MAX_VALUES = 100;

export interface McpCompletionResult {
    completion: { values: string[]; total?: number; hasMore?: boolean };
}

/**
 * A 2026-07-28 `input_required` answer (MRTR, #6121): the server asks the
 * client to gather input and re-send the original request with
 * `inputResponses`. Used only where the client declared the capability the
 * request needs; see `elicitationContextOf`.
 */
export interface McpInputRequiredResult {
    resultType: 'input_required';
    inputRequests: Record<string, { method: 'elicitation/create'; params: Record<string, unknown> }>;
}

/** What a stateless `tools/call` brought for a server that may ask the user (#6121). */
export interface McpElicitationContext {
    /** The client declared form elicitation in this request's `_meta`. */
    supported: boolean;
    /** The `inputResponses` of a re-sent request, as sent; each is validated by its consumer. */
    responses: Readonly<Record<string, unknown>>;
}

export interface McpResourceContents {
    contents: Array<{ uri: string; mimeType?: string; text: string }>;
}

/**
 * The tenant-scoped callbacks the route supplies. Each already runs the
 * authenticated, RLS-scoped, audited chain — this protocol layer just routes
 * to them.
 */
export interface McpHandlers {
    listTools: () => McpToolDescriptor[] | Promise<McpToolDescriptor[]>;
    callTool: (
        name: string,
        args: unknown,
        elicitation?: McpElicitationContext,
    ) => Promise<McpToolResult | McpInputRequiredResult>;
    listResources: () => McpResourceDescriptor[] | Promise<McpResourceDescriptor[]>;
    readResource: (uri: string) => Promise<McpResourceContents>;
    /** `resources/templates/list` (#6121); absent: the method is not found. */
    listResourceTemplates?: () => McpResourceTemplate[] | Promise<McpResourceTemplate[]>;
    /**
     * `completion/complete` (#6121); absent: not advertised, and not found.
     * Throws `badRequest` for a reference it does not know (`-32602`).
     */
    complete?: (request: McpCompletionRequest) => Promise<McpCompletionResult>;
    /**
     * Whether the route opens `subscriptions/listen` streams (#6121). The
     * stream is not a JSON-RPC response, so the route answers it itself; this
     * flag only shapes what the stateless capabilities advertise.
     */
    listensForChanges?: boolean;
    /** `prompts/list` (#6121); absent: not advertised, and both prompt methods are not found. */
    listPrompts?: () => McpPromptDescriptor[] | Promise<McpPromptDescriptor[]>;
    /** `prompts/get`; throws `badRequest` for an unknown prompt or a bad argument (`-32602`). */
    getPrompt?: (name: string, args: Record<string, string>) => Promise<McpPromptResult>;
}

// ─── Paging ───

/**
 * How many entries one `tools/list` or `resources/list` page carries (#6117).
 *
 * Above any catalogue this build offers today, so a client that never asks for
 * a second page sees exactly what it saw before paging existed: the whole list
 * and no `nextCursor`. It bounds a response once external tools grow a tenant's
 * catalogue past it.
 */
export const MCP_LIST_PAGE_SIZE = 100;

/**
 * One page of an already FILTERED list.
 *
 * The caller filters (grants, policy card, approval pins) before this runs, so
 * a cursor indexes only into what this caller may see, and the page count can
 * never reveal the size of the unfiltered set.
 *
 * The cursor is opaque to the client: `o:<offset>`, base64url. A cursor we
 * could not have issued (not ours, not a whole number, past the end) is
 * `null`, which the dispatch answers `-32602 Invalid params`, as the
 * specification asks.
 */
export function pageOfList<T>(
    items: readonly T[],
    cursor: unknown,
    pageSize: number = MCP_LIST_PAGE_SIZE,
): { page: T[]; nextCursor?: string } | null {
    let offset = 0;
    if (cursor !== undefined) {
        if (typeof cursor !== 'string' || cursor.length > 64) return null;
        const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
        const match = /^o:(\d{1,9})$/.exec(decoded);
        if (!match) return null;
        offset = Number(match[1]);
        // A cursor names where the NEXT page starts, so it is never 0 and never
        // at or past the end: we issue one only while entries remain.
        if (offset === 0 || offset >= items.length) return null;
    }
    const end = offset + pageSize;
    const page = items.slice(offset, end);
    return end < items.length
        ? {
              page,
              nextCursor: Buffer.from(`o:${end}`, 'utf8').toString('base64url'),
          }
        : { page };
}

/** The `cursor` of a list request's params, as sent (validated by `pageOfList`). */
function cursorOf(params: unknown): unknown {
    return params && typeof params === 'object'
        ? (params as { cursor?: unknown }).cursor
        : undefined;
}

// ─── Dispatch ───

/**
 * Route a single JSON-RPC request to the matching MCP method. Returns the
 * JSON-RPC response, or `null` for a notification (no `id`) which gets a bare
 * 202 with no body.
 *
 * Handler exceptions are NOT swallowed here — the route maps AppErrors
 * (unauthorized/forbidden) to the right HTTP status, and unexpected throws to
 * a JSON-RPC InternalError, so tool-level failures never leak internals.
 */
export async function dispatchMcp(
    request: JsonRpcRequest,
    handlers: McpHandlers,
): Promise<JsonRpcResponse | null> {
    if (modernVersionOf(request) !== undefined) return dispatchModern(request, handlers);

    const { id = null, method, params } = request;
    const isNotification = request.id === undefined;

    switch (method) {
        case 'initialize': {
            const requested = (params as { protocolVersion?: string } | undefined)?.protocolVersion;
            const protocolVersion =
                requested && (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
                    ? requested
                    : LATEST_PROTOCOL_VERSION;
            return rpcSuccess(id, {
                protocolVersion,
                capabilities: serverCapabilitiesFor(handlers),
                serverInfo: SERVER_INFO,
                instructions: SERVER_INSTRUCTIONS,
            });
        }

        // A stateless method, answered on the handshake path too: a client
        // probing which era this server speaks may send it bare.
        case 'server/discover':
            return rpcSuccess(id, discoverResult(handlers));

        case 'notifications/initialized':
        case 'notifications/cancelled':
            // Client-side notifications — acknowledge with no response.
            return null;

        case 'ping':
            return rpcSuccess(id, {});

        default: {
            const shared = await dispatchShared(id, method, params, handlers);
            if (shared) return shared;
            if (isNotification) return null;
            return rpcError(id, RpcErrorCode.MethodNotFound, `Method not found: ${method}`);
        }
    }
}

/**
 * The methods both eras share, answered identically: the result a handshake
 * client receives is the result a stateless client receives, before the
 * stateless envelope (`decorateModern`). `undefined` for any other method.
 */
async function dispatchShared(
    id: JsonRpcId,
    method: string,
    params: unknown,
    handlers: McpHandlers,
    modern = false,
): Promise<JsonRpcResponse | undefined> {
    switch (method) {
        case 'tools/list': {
            const paged = pageOfList(await handlers.listTools(), cursorOf(params));
            if (!paged) return rpcError(id, RpcErrorCode.InvalidParams, 'Invalid cursor');
            return rpcSuccess(id, {
                tools: paged.page,
                ...(paged.nextCursor ? { nextCursor: paged.nextCursor } : {}),
            });
        }

        case 'tools/call': {
            const p = params as { name?: string; arguments?: unknown } | undefined;
            if (!p?.name) return rpcError(id, RpcErrorCode.InvalidParams, 'Missing tool name');
            const result = await handlers.callTool(
                p.name,
                p.arguments ?? {},
                elicitationContextOf(params, modern),
            );
            return rpcSuccess(id, result);
        }

        case 'resources/list': {
            const paged = pageOfList(await handlers.listResources(), cursorOf(params));
            if (!paged) return rpcError(id, RpcErrorCode.InvalidParams, 'Invalid cursor');
            return rpcSuccess(id, {
                resources: paged.page,
                ...(paged.nextCursor ? { nextCursor: paged.nextCursor } : {}),
            });
        }

        case 'resources/read': {
            const p = params as { uri?: string } | undefined;
            if (!p?.uri) return rpcError(id, RpcErrorCode.InvalidParams, 'Missing resource uri');
            return rpcSuccess(id, await handlers.readResource(p.uri));
        }

        case 'resources/templates/list': {
            if (!handlers.listResourceTemplates) return undefined;
            const paged = pageOfList(await handlers.listResourceTemplates(), cursorOf(params));
            if (!paged) return rpcError(id, RpcErrorCode.InvalidParams, 'Invalid cursor');
            return rpcSuccess(id, {
                resourceTemplates: paged.page,
                ...(paged.nextCursor ? { nextCursor: paged.nextCursor } : {}),
            });
        }

        case 'prompts/list': {
            if (!handlers.listPrompts) return undefined;
            const paged = pageOfList(await handlers.listPrompts(), cursorOf(params));
            if (!paged) return rpcError(id, RpcErrorCode.InvalidParams, 'Invalid cursor');
            return rpcSuccess(id, {
                prompts: paged.page,
                ...(paged.nextCursor ? { nextCursor: paged.nextCursor } : {}),
            });
        }

        case 'prompts/get': {
            if (!handlers.listPrompts || !handlers.getPrompt) return undefined;
            const p = params as { name?: unknown; arguments?: unknown } | undefined;
            if (typeof p?.name !== 'string' || !p.name) {
                return rpcError(id, RpcErrorCode.InvalidParams, 'Missing prompt name');
            }
            const args = promptArgumentsOf(p.arguments);
            if (!args) return rpcError(id, RpcErrorCode.InvalidParams, 'Invalid prompt arguments');
            return rpcSuccess(id, await handlers.getPrompt(p.name, args));
        }

        case 'completion/complete': {
            if (!handlers.complete) return undefined;
            const request = completionRequestOf(params);
            if (!request) {
                return rpcError(id, RpcErrorCode.InvalidParams, 'Invalid completion request');
            }
            const answer = await handlers.complete(request);
            return rpcSuccess(id, { completion: boundedCompletion(answer.completion) });
        }

        default:
            return undefined;
    }
}

export const META_CLIENT_CAPABILITIES = 'io.modelcontextprotocol/clientCapabilities';

/**
 * Whether this request may be answered `input_required` with a form, and what
 * it brought back. Only a stateless request can be (the handshake era has no
 * MRTR), and only when its `_meta` declares `elicitation` (an empty object
 * there means form mode, as the specification reads it) or `elicitation.form`.
 */
export function elicitationContextOf(params: unknown, modern: boolean): McpElicitationContext {
    const p = (params && typeof params === 'object' ? params : {}) as {
        _meta?: Record<string, unknown>;
        inputResponses?: unknown;
    };
    const caps = p._meta?.[META_CLIENT_CAPABILITIES] as { elicitation?: unknown } | undefined;
    const elicitation = caps && typeof caps === 'object' ? caps.elicitation : undefined;
    const declared =
        !!elicitation &&
        typeof elicitation === 'object' &&
        (Object.keys(elicitation).length === 0 || 'form' in (elicitation as object));
    const responses =
        modern && p.inputResponses && typeof p.inputResponses === 'object' && !Array.isArray(p.inputResponses)
            ? (p.inputResponses as Record<string, unknown>)
            : {};
    return { supported: modern && declared, responses };
}

/** A prompt's `arguments`: an object of string values, or absent. `null` otherwise. */
function promptArgumentsOf(raw: unknown): Record<string, string> | null {
    if (raw === undefined) return {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const args: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) {
        if (typeof v !== 'string') return null;
        args[k] = v;
    }
    return args;
}

/** Longest argument value a completion request may carry; a prefix, not a document. */
const MAX_COMPLETION_VALUE = 256;

/** A `completion/complete` request's params, validated in shape; `null` when malformed. */
function completionRequestOf(params: unknown): McpCompletionRequest | null {
    if (!params || typeof params !== 'object') return null;
    const p = params as { ref?: unknown; argument?: unknown; context?: unknown };
    const ref = p.ref as { type?: unknown; uri?: unknown; name?: unknown } | undefined;
    const argument = p.argument as { name?: unknown; value?: unknown } | undefined;
    if (!ref || typeof ref !== 'object' || !argument || typeof argument !== 'object') return null;
    if (typeof argument.name !== 'string' || typeof argument.value !== 'string') return null;
    if (argument.value.length > MAX_COMPLETION_VALUE) return null;
    let parsedRef: McpCompletionRef;
    if (ref.type === 'ref/resource' && typeof ref.uri === 'string') {
        parsedRef = { type: 'ref/resource', uri: ref.uri };
    } else if (ref.type === 'ref/prompt' && typeof ref.name === 'string') {
        parsedRef = { type: 'ref/prompt', name: ref.name };
    } else {
        return null;
    }
    const contextArgs = (p.context as { arguments?: unknown } | undefined)?.arguments;
    const chosen: Record<string, string> = {};
    if (contextArgs && typeof contextArgs === 'object' && !Array.isArray(contextArgs)) {
        for (const [k, v] of Object.entries(contextArgs)) {
            if (typeof v === 'string' && v.length <= MAX_COMPLETION_VALUE) chosen[k] = v;
        }
    }
    return {
        ref: parsedRef,
        argument: { name: argument.name, value: argument.value },
        ...(Object.keys(chosen).length > 0 ? { context: { arguments: chosen } } : {}),
    };
}

/** At most `MCP_COMPLETION_MAX_VALUES` values, with `hasMore` saying when some were cut. */
function boundedCompletion(
    completion: McpCompletionResult['completion'],
): McpCompletionResult['completion'] {
    const values = completion.values.slice(0, MCP_COMPLETION_MAX_VALUES);
    const cut = completion.values.length > values.length;
    return {
        values,
        ...(completion.total !== undefined ? { total: completion.total } : {}),
        ...(cut || completion.hasMore ? { hasMore: true } : {}),
    };
}

// ─── The stateless era (2026-07-28, #6119) ───

/** A request's `_meta` object, if it sent one. */
function requestMetaOf(request: unknown): Record<string, unknown> | undefined {
    if (!request || typeof request !== 'object') return undefined;
    const params = (request as { params?: unknown }).params;
    if (!params || typeof params !== 'object') return undefined;
    const meta = (params as { _meta?: unknown })._meta;
    return meta && typeof meta === 'object' && !Array.isArray(meta)
        ? (meta as Record<string, unknown>)
        : undefined;
}

/**
 * The version a stateless request names in its `_meta`, as sent. `undefined`
 * when it names none, which is a handshake-era message; a value that is not a
 * string is still a stateless message, and answers `-32022`.
 */
export function modernVersionOf(request: unknown): unknown {
    return requestMetaOf(request)?.[META_PROTOCOL_VERSION];
}

/** `server/discover`'s answer, the same for every caller. */
function discoverResult(handlers: McpHandlers): Record<string, unknown> {
    return {
        supportedVersions: [...ALL_PROTOCOL_VERSIONS],
        capabilities: serverCapabilitiesFor(handlers, 'stateless'),
        instructions: SERVER_INSTRUCTIONS,
        // Nothing in it varies by caller or changes inside a build.
        ttlMs: 3_600_000,
        cacheScope: 'public',
    };
}

/**
 * How long a stateless list or read may be cached (`CacheableResult`): not at
 * all, and only by this caller. A tool list follows the agent's grants and the
 * tenant's approved pins, a resource reads live tenant data, and both can change
 * at any moment. Caching would grant nothing (every call is authorized afresh),
 * but a stale list would offer a tool that is then refused.
 */
const UNCACHED_PRIVATE = { ttlMs: 0, cacheScope: 'private' } as const;

const CACHEABLE_METHODS: ReadonlySet<string> = new Set([
    'tools/list',
    'resources/list',
    'resources/read',
    'resources/templates/list',
    'completion/complete',
    'prompts/list',
    'prompts/get',
]);

/** The stateless result envelope: `resultType`, the server's identity, and the cache hints. */
function decorateModern(method: string, response: JsonRpcResponse): JsonRpcResponse {
    if (!('result' in response)) return response;
    const result = (response.result ?? {}) as Record<string, unknown>;
    const meta = (result._meta && typeof result._meta === 'object' ? result._meta : {}) as Record<
        string,
        unknown
    >;
    // An `input_required` answer keeps its type and is never cached: it is a
    // question for this request, not content.
    const inputRequired = result.resultType === 'input_required';
    return rpcSuccess(response.id, {
        ...result,
        ...(CACHEABLE_METHODS.has(method) && !inputRequired ? UNCACHED_PRIVATE : {}),
        resultType: inputRequired ? 'input_required' : 'complete',
        _meta: { ...meta, [META_SERVER_INFO]: SERVER_INFO },
    });
}

/**
 * A stateless request, already admitted (`admitMcpPayload` checked its
 * version and headers). There is no handshake: `initialize`, its notification
 * and `ping` are not methods of this era, and answer method-not-found.
 */
async function dispatchModern(
    request: JsonRpcRequest,
    handlers: McpHandlers,
): Promise<JsonRpcResponse | null> {
    const { id = null, method, params } = request;
    const version = modernVersionOf(request);
    if (
        typeof version !== 'string' ||
        !(MODERN_PROTOCOL_VERSIONS as readonly string[]).includes(version)
    ) {
        // Reached only by a caller that skipped admission, which every route runs.
        return unsupportedVersion(id, version);
    }

    if (request.id === undefined) {
        // This revision defines no client notification over HTTP; one is
        // acknowledged and ignored, as the transport asks.
        return null;
    }

    if (method === 'server/discover')
        return decorateModern(method, rpcSuccess(id, discoverResult(handlers)));
    const shared = await dispatchShared(id, method, params, handlers, true);
    if (shared) return decorateModern(method, shared);
    return rpcError(id, RpcErrorCode.MethodNotFound, `Method not found: ${method}`);
}

function unsupportedVersion(id: JsonRpcId, requested: unknown): JsonRpcError {
    return rpcError(id, RpcErrorCode.UnsupportedProtocolVersion, 'Unsupported protocol version', {
        supported: [...ALL_PROTOCOL_VERSIONS],
        requested: typeof requested === 'string' ? requested : String(requested),
    });
}

// ─── Admission of a POST body ───

/** What `admitMcpPayload` reads headers through: `Headers` satisfies it. */
export interface HeaderReader {
    get(name: string): string | null;
}

export type McpAdmission =
    | {
          ok: true;
          /** The messages to dispatch, in order. */
          requests: unknown[];
          /** Whether the body was a JSON array, which shapes the reply. */
          batch: boolean;
          /** A stateless (2026-07-28) message: one per POST, HTTP status from `httpStatusOf`. */
          modern: boolean;
      }
    | { ok: false; status: number; body: JsonRpcError };

const MODERN_NAMED_METHODS: Readonly<Record<string, 'name' | 'uri'>> = {
    'tools/call': 'name',
    'prompts/get': 'name',
    'resources/read': 'uri',
};

/** RFC 9110 field-value characters: visible ASCII, space and tab. */
const HEADER_SAFE = /^[\x20-\x7E\t]*$/;
const BASE64_SENTINEL = /^=\?base64\?([A-Za-z0-9+/]*={0,2})\?=$/;

/** A mirrored header's value as the body would carry it, or `null` when it is malformed. */
function decodeHeaderValue(raw: string): string | null {
    if (!HEADER_SAFE.test(raw)) return null;
    const sentinel = BASE64_SENTINEL.exec(raw);
    if (!sentinel) return raw;
    const bytes = Buffer.from(sentinel[1], 'base64');
    const text = bytes.toString('utf8');
    // A sentinel that does not hold UTF-8 is malformed, not a different name.
    return Buffer.from(text, 'utf8').equals(bytes) ? text : null;
}

function headerMismatch(id: JsonRpcId, message: string): McpAdmission {
    return {
        ok: false,
        status: 400,
        body: rpcError(id, RpcErrorCode.HeaderMismatch, `Header mismatch: ${message}`),
    };
}

/**
 * Decide, before anything is dispatched, which era a POST speaks and whether a
 * stateless one may go on (#6119).
 *
 * A body is STATELESS when a message names a version in `_meta`, or when the
 * `MCP-Protocol-Version` header names a version that is not a handshake one (a
 * handshake client sends the header too, from 2025-06-18 on). Everything else
 * is the handshake era and passes through untouched, batches included.
 *
 * A stateless body is refused, HTTP 400, when it:
 *   - is a batch: the transport carries one message per POST;
 *   - names a version that is not a string, or not one this server serves
 *     (`-32022`, listing every version it does serve);
 *   - lacks a mirrored header, or one disagrees with the body, or holds a
 *     character a header may not (`-32020`): `MCP-Protocol-Version` against the
 *     `_meta` version, `Mcp-Method` against `method`, and `Mcp-Name` against
 *     `params.name` or `params.uri` for `tools/call`, `prompts/get` and
 *     `resources/read`, decoded from its base64 sentinel first.
 *
 * The header check comes first, because a header that disagrees with the body
 * leaves the version itself in doubt. None of it authenticates anybody: it runs
 * after the route's credential check and before any work.
 */
export function admitMcpPayload(payload: unknown, headers: HeaderReader): McpAdmission {
    const batch = Array.isArray(payload);
    const requests: unknown[] = batch ? (payload as unknown[]) : [payload];
    const headerVersion = headers.get('mcp-protocol-version');
    const headerIsModern =
        headerVersion !== null && !HANDSHAKE_ERA_VERSIONS.includes(headerVersion.trim());
    const modern = headerIsModern || requests.some((r) => modernVersionOf(r) !== undefined);
    if (!modern) return { ok: true, requests, batch, modern: false };

    if (batch) {
        return {
            ok: false,
            status: 400,
            body: rpcError(
                null,
                RpcErrorCode.InvalidRequest,
                'A 2026-07-28 request is sent one message per POST, not as a batch.',
            ),
        };
    }

    const request = payload as Partial<JsonRpcRequest> | null;
    const id = request && typeof request === 'object' ? (request.id ?? null) : null;
    const bodyVersion = modernVersionOf(request);
    const method = request && typeof request.method === 'string' ? request.method : undefined;

    if (headerVersion === null) return headerMismatch(id, 'MCP-Protocol-Version header is missing');
    const decodedVersion = decodeHeaderValue(headerVersion);
    if (decodedVersion === null)
        return headerMismatch(id, 'MCP-Protocol-Version header is malformed');
    if (bodyVersion === undefined) {
        return headerMismatch(
            id,
            `MCP-Protocol-Version names a version the request's _meta does not`,
        );
    }
    if (decodedVersion !== bodyVersion) {
        return headerMismatch(
            id,
            'MCP-Protocol-Version header does not match the version in _meta',
        );
    }

    const methodHeader = headers.get('mcp-method');
    if (methodHeader === null) return headerMismatch(id, 'Mcp-Method header is missing');
    if (method === undefined || decodeHeaderValue(methodHeader) !== method) {
        return headerMismatch(id, 'Mcp-Method header does not match the request method');
    }

    const nameField = MODERN_NAMED_METHODS[method];
    if (nameField) {
        const nameHeader = headers.get('mcp-name');
        const bodyName = (request?.params as Record<string, unknown> | undefined)?.[nameField];
        if (nameHeader === null) return headerMismatch(id, 'Mcp-Name header is missing');
        const decodedName = decodeHeaderValue(nameHeader);
        if (decodedName === null) return headerMismatch(id, 'Mcp-Name header is malformed');
        if (typeof bodyName !== 'string' || decodedName !== bodyName) {
            return headerMismatch(id, `Mcp-Name header does not match params.${nameField}`);
        }
    }

    if (
        typeof bodyVersion !== 'string' ||
        !(MODERN_PROTOCOL_VERSIONS as readonly string[]).includes(bodyVersion)
    ) {
        return {
            ok: false,
            status: 400,
            body: unsupportedVersion(id, bodyVersion),
        };
    }

    return { ok: true, requests, batch: false, modern: true };
}

/**
 * The HTTP status of a stateless reply: 400 for the three refusals the
 * transport binds to it, 404 for a method this server does not implement, 200
 * otherwise. A handshake-era reply is always 200, as it was.
 */
export function httpStatusOf(response: JsonRpcResponse, modern: boolean): number {
    if (!modern || !('error' in response)) return 200;
    switch (response.error.code) {
        case RpcErrorCode.HeaderMismatch:
        case RpcErrorCode.MissingRequiredClientCapability:
        case RpcErrorCode.UnsupportedProtocolVersion:
            return 400;
        case RpcErrorCode.MethodNotFound:
            return 404;
        default:
            return 200;
    }
}
