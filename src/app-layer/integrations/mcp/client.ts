/**
 * OUTBOUND MCP — the client half, so an agent can inspect a system this
 * deployment does not own.
 *
 * ── WHY THIS IS NOT UNDER `src/lib/mcp/` ────────────────────────────────────
 *
 * That directory is the SERVER: the inbound JSON-RPC handler, and
 * `tests/guardrails/mcp-server-coverage.test.ts` refuses ANY Prisma import
 * beneath it — the lock that stops a tool bypassing the
 * `TenantApiKey -> RLS -> permission -> usecase -> audit` chain. A client is
 * the opposite direction and will eventually need a connection row, so it
 * belongs with the integrations rather than inside that lock.
 *
 * The wire shapes are IMPORTED from the server's `protocol.ts` rather than
 * restated. One dialect, one place: a client that re-declared
 * `JsonRpcRequest` would drift from the server the first time either moved,
 * and the two are meant to speak the same protocol.
 *
 * ── EVERY REQUEST GOES THROUGH `safeFetch` ──────────────────────────────────
 *
 * An MCP server URL is tenant-supplied, which makes it exactly the SSRF
 * primitive `automation/webhook-safety.ts` was written for. That module
 * already does more than a fresh implementation would have: https only, DNS
 * re-resolution of every address to defeat rebinding, the connection PINNED
 * to those pre-validated IPs through an undici dispatcher so DNS cannot move
 * between check and connect, the hostname preserved for TLS SNI, and
 * redirects REFUSED rather than followed — because a re-validated hop proves
 * only that the next host is public, never that anybody configured it.
 *
 * Reusing it means an MCP connection inherits all of that, and any future
 * hardening lands in both places at once.
 *
 * ── WHAT THIS FILE DELIBERATELY DOES NOT DO ─────────────────────────────────
 *
 * It does not decide authority. No grant check, no scope check, no audit row,
 * no catalogue pin. Those belong to the layers above and are tracked on the
 * issue: an external tool becomes reachable only by being PINNED into a
 * tenant's manifest and GRANTED to an agent, and a client that quietly
 * authorised its own calls would be the widening term this subsystem forbids.
 *
 * This is transport, and transport is all it is.
 */
import {
    wirePost,
    WireCapExceededError,
    WireEgressError,
    WireTimeoutError,
    type WireResponse,
} from '@/lib/mcp/wire-transport';
import { findInternalSecret } from './egress-scan';
import { MCP_TOOL_NAME_MAX_LENGTH } from '@/lib/mcp/external-tool-name';
import {
    LATEST_PROTOCOL_VERSION,
    META_PROTOCOL_VERSION,
    MODERN_PROTOCOL_VERSIONS,
    SUPPORTED_PROTOCOL_VERSIONS,
    type JsonRpcResponse,
    type McpToolDescriptor,
    type McpToolResult,
} from '@/lib/mcp/protocol';

/**
 * How long one call may take, and how much it may return.
 *
 * BOTH are needed and they fail differently. A timeout bounds a server that
 * never answers; the byte cap bounds one that answers for ever. Without the
 * second, a hostile or broken endpoint streams until the process dies, and
 * the failure surfaces as an OOM in a worker rather than as a bad connection.
 *
 * The cap is enforced on the BODY WE READ — a streaming count that aborts the
 * transfer the moment it is exceeded. A declared `Content-Length` above the cap
 * is ALSO refused, as of #3303, and that is not a contradiction: a header is a
 * claim by the other side and costs nothing to lie about, so it is allowed to
 * cause a refusal and never an acceptance. A lying server simply meets the
 * streaming count instead, which is the actual check.
 *
 * Both now live in `lib/mcp/wire-transport.ts`, shared with the legacy-access
 * client.
 */
export const MCP_CALL_TIMEOUT_MS = 30_000;
export const MCP_MAX_RESPONSE_BYTES = 1_000_000;

export class McpClientError extends Error {
    constructor(
        message: string,
        readonly code?: number,
    ) {
        super(message);
        this.name = 'McpClientError';
    }
}

/**
 * Wire errors onto this client's single error type.
 *
 * The transport knows nothing about MCP, so each of its three shapes becomes
 * the sentence a caller of this client already expects. The messages keep the
 * method name, because that is what makes them actionable in a log, and they
 * still never include the body — it is attacker-influenced text of unknown
 * shape.
 */
function asMcpClientError(e: unknown, method: string): McpClientError {
    if (e instanceof McpClientError) return e;
    if (e instanceof WireCapExceededError) {
        return new McpClientError(
            `MCP response exceeded ${e.cap} bytes — refusing to buffer it`,
        );
    }
    if (e instanceof WireTimeoutError) {
        return new McpClientError(
            `MCP server did not answer ${method} within ${e.budgetMs}ms (${e.phase})`,
        );
    }
    if (e instanceof WireEgressError) {
        const why = e.cause instanceof Error ? e.cause.message : String(e.cause);
        return new McpClientError(`MCP request for ${method} could not be sent: ${why}`);
    }
    return new McpClientError(`MCP request for ${method} failed`);
}

export interface McpClientOptions {
    /** Tenant-supplied endpoint. Validated by `safeFetch`, never here. */
    url: string;
    /** Sent as `Authorization`. The caller resolves it from the connection's secrets. */
    authorization?: string;
    timeoutMs?: number;
    maxResponseBytes?: number;
}

/** The identity this deployment presents to an external server. */
const CLIENT_INFO = { name: 'inflect-compliance', version: '1.0.0' } as const;

let nextId = 0;

// ─── Which protocol era a server speaks (#6119) ─────────────────────────────
//
// A 2026-07-28 server is STATELESS: each request names its version and
// capabilities in `params._meta`, and the HTTP headers mirror the body. A
// handshake-era server (2025-06-18 and earlier) knows nothing of that. This
// client speaks both, and finds out which a server is the way the transport
// specification describes for HTTP: send the stateless form first, then
//
//   - a 200 whose result carries `resultType` is a stateless server, and one
//     whose result does not is a handshake server (a stateless server MUST send
//     it). Either way the answer stands: a handshake server that ignored our
//     `_meta` still answered the request;
//   - a 400, 404 or 405 carrying a stateless error (-32020, -32021, -32022, or
//     -32601 on a 404) is a stateless server refusing, and is reported as such,
//     EXCEPT a -32022 that lists a handshake version we speak, which is a
//     dual-era server telling us to use it;
//   - a 400, 404 or 405 with any other body is a handshake server that refused
//     the unfamiliar shape, and the request is sent ONCE more in the old form.
//     A refusal executed nothing, so the second send cannot repeat an effect.
//
// The answer is remembered per endpoint for `ERA_TTL_MS`, as the specification
// suggests, so the detection costs at most one extra request an hour. Any
// other failure (401, 403, 5xx, a timeout) says nothing about the era and
// changes nothing.
//
// The legacy-access client (`src/lib/mcp/client/`) keeps the handshake alone:
// its servers implement our own contract (owner decision, 2026-12-05).

/** The stateless revision this client speaks. */
const MODERN_VERSION = MODERN_PROTOCOL_VERSIONS[0];

type Era = 'modern' | 'legacy';

/** How long an endpoint's era is remembered. */
const ERA_TTL_MS = 60 * 60 * 1000;
/** How many endpoints are remembered at once; the oldest is forgotten first. */
const ERA_CACHE_MAX = 1000;

const eraByEndpoint = new Map<string, { era: Era; at: number }>();

function rememberedEra(url: string): Era | undefined {
    const entry = eraByEndpoint.get(url);
    if (!entry) return undefined;
    if (Date.now() - entry.at > ERA_TTL_MS) {
        eraByEndpoint.delete(url);
        return undefined;
    }
    return entry.era;
}

function rememberEra(url: string, era: Era): void {
    eraByEndpoint.delete(url);
    eraByEndpoint.set(url, { era, at: Date.now() });
    if (eraByEndpoint.size > ERA_CACHE_MAX) {
        const oldest = eraByEndpoint.keys().next().value;
        if (oldest !== undefined) eraByEndpoint.delete(oldest);
    }
}

/** Forget every endpoint's era. For tests, which share one module across cases. */
export function forgetMcpProtocolEras(): void {
    eraByEndpoint.clear();
}

/** The era this client would speak to `url` next, if it has learned it. For tests and diagnostics. */
export function knownMcpProtocolEra(url: string): Era | undefined {
    return rememberedEra(url);
}

/** The stateless refusals the transport binds to a 400. */
const MODERN_REFUSAL_CODES: ReadonlySet<number> = new Set([-32020, -32021, -32022]);

/**
 * A header value as the 2026-07-28 transport carries it: as-is when it is plain
 * visible ASCII, otherwise (or when it looks like the sentinel itself) as
 * `=?base64?…?=` over its UTF-8.
 */
function headerValue(value: string): string {
    const plain = /^[\x21-\x7E](?:[\x20-\x7E]*[\x21-\x7E])?$/.test(value);
    const looksLikeSentinel = value.startsWith('=?base64?') && value.endsWith('?=');
    return plain && !looksLikeSentinel ? value : `=?base64?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

/** What one POST came back as, before the era decides what it means. */
type Exchange =
    | { kind: 'reply'; reply: JsonRpcResponse }
    | { kind: 'refused'; status: number; reply: JsonRpcResponse | null; challenge: string | null };

/**
 * One JSON-RPC round trip, retried once in the handshake form when a server
 * refuses the stateless one (see the era notes above).
 *
 * Notifications are not supported and that is deliberate: every call this
 * client makes is on behalf of an agent step that has to be recorded, and a
 * fire-and-forget message is a call with no result to record.
 */
async function rpc(
    opts: McpClientOptions,
    method: string,
    params?: Record<string, unknown>,
): Promise<unknown> {
    // EGRESS. Ahead of the timer and the socket, because a refusal must not be
    // observable to the far end — not even as a connection it can time.
    //
    // Scanned here rather than in `callTool` so the check covers every method
    // this client will ever send, including ones added later. `initialize` and
    // `tools/list` pass our own constants and cannot trip it; the authorization
    // header is a tenant secret that travels BY DESIGN and is not part of
    // `params`, so it is correctly out of scope.
    const leaked = findInternalSecret(params);
    if (leaked) {
        throw new McpClientError(
            `mcp_egress_blocked: the arguments for ${method} contain ${leaked}, ` +
            'which must never be sent to an external server. The run was stopped ' +
            'before any bytes left. Nothing was sent.',
        );
    }

    if (rememberedEra(opts.url) !== 'legacy') {
        const exchange = await post(opts, method, params, 'modern');
        if (exchange.kind === 'reply') {
            const reply = exchange.reply;
            if ('result' in reply) {
                const result = reply.result as Record<string, unknown> | undefined;
                rememberEra(opts.url, result && typeof result === 'object' && 'resultType' in result ? 'modern' : 'legacy');
                return modernResult(result, method);
            }
            if (!fallsBackToHandshake(reply)) {
                if (MODERN_REFUSAL_CODES.has(reply.error.code)) rememberEra(opts.url, 'modern');
                throw refusal(reply, method);
            }
        } else if (exchange.reply && isModernRefusal(exchange.status, exchange.reply)) {
            rememberEra(opts.url, 'modern');
            if (!fallsBackToHandshake(exchange.reply)) throw refusal(exchange.reply, method);
        } else if (![400, 404, 405].includes(exchange.status)) {
            throw httpRefusal(exchange, method);
        }
        // A handshake server, or a dual-era one that named a handshake version.
        rememberEra(opts.url, 'legacy');
    }

    const exchange = await post(opts, method, params, 'legacy');
    if (exchange.kind === 'refused') throw httpRefusal(exchange, method);
    if ('error' in exchange.reply && exchange.reply.error) throw refusal(exchange.reply, method);
    return (exchange.reply as { result?: unknown }).result;
}

/** A stateless refusal carried on a 400, or a method-not-found on a 404. */
function isModernRefusal(status: number, reply: JsonRpcResponse): boolean {
    if (!('error' in reply) || !reply.error) return false;
    if (status === 400 && MODERN_REFUSAL_CODES.has(reply.error.code)) return true;
    return status === 404 && reply.error.code === -32601;
}

/** A -32022 that lists a handshake version this client speaks, and not ours. */
function fallsBackToHandshake(reply: JsonRpcResponse): boolean {
    if (!('error' in reply) || !reply.error || reply.error.code !== -32022) return false;
    const supported = (reply.error.data as { supported?: unknown } | undefined)?.supported;
    if (!Array.isArray(supported) || supported.includes(MODERN_VERSION)) return false;
    return supported.some((v) => (SUPPORTED_PROTOCOL_VERSIONS as readonly unknown[]).includes(v));
}

/**
 * A stateless result, as a caller reads it: the `resultType` framing removed,
 * so a result reads the same whichever era answered. A result asking for more
 * input (`input_required`) is a request this client cannot answer.
 */
function modernResult(result: Record<string, unknown> | undefined, method: string): unknown {
    if (!result || typeof result !== 'object' || !('resultType' in result)) return result;
    const { resultType, ...rest } = result;
    if (resultType !== 'complete') {
        throw new McpClientError(
            `MCP server answered ${method} with a result this client cannot act on (${boundedServerText(String(resultType))})`,
        );
    }
    return rest;
}

function refusal(reply: JsonRpcResponse, method: string): McpClientError {
    const error = (reply as { error: { code: number; message?: unknown } }).error;
    // BOUNDED and control-character-stripped: this is attacker-influenced text
    // of unknown shape, and an error string is one of the few places in this
    // codebase that reliably reaches a log.
    //
    // It used to be interpolated verbatim. The body cap is the only limit a
    // JSON-RPC `error.message` had, so a hostile or merely broken server could
    // put most of a megabyte of arbitrary text into the thrown error — and from
    // there into the API error response, the logs, and any run step or audit
    // text built from it. Control characters could break the line structure of
    // whatever read it.
    //
    // The same call `describeAuthChallenge` makes, and for the same stated
    // reason. The CODE is passed through untouched — it is a number, and it is
    // the part worth acting on.
    return new McpClientError(`MCP server refused ${method}: ${boundedServerText(error.message)}`, error.code);
}

function httpRefusal(exchange: { status: number; challenge: string | null }, method: string): McpClientError {
    return new McpClientError(
        `MCP server answered HTTP ${exchange.status} to ${method}${exchange.challenge ? ` (${exchange.challenge})` : ''}`,
    );
}

/** One POST, in the era given. */
async function post(
    opts: McpClientOptions,
    method: string,
    params: Record<string, unknown> | undefined,
    era: Era,
): Promise<Exchange> {
    const timeoutMs = opts.timeoutMs ?? MCP_CALL_TIMEOUT_MS;
    const maxBytes = opts.maxResponseBytes ?? MCP_MAX_RESPONSE_BYTES;

    const requestId = `ic-${++nextId}`;

    const sentParams =
        era === 'modern'
            ? {
                  ...(params ?? {}),
                  _meta: {
                      [META_PROTOCOL_VERSION]: MODERN_VERSION,
                      'io.modelcontextprotocol/clientCapabilities': {},
                      'io.modelcontextprotocol/clientInfo': CLIENT_INFO,
                  },
              }
            : params;
    const name = params?.name ?? params?.uri;
    const mirrored: Record<string, string> =
        era === 'modern'
            ? {
                  'Mcp-Method': method,
                  ...(typeof name === 'string' && (method === 'tools/call' || method === 'resources/read' || method === 'prompts/get')
                      ? { 'Mcp-Name': headerValue(name) }
                      : {}),
              }
            : {};

    // EGRESS lives in `wire-transport.ts` (#3303): one `safeFetch` branch, one
    // byte cap, one timer. Two behaviours arrive with the move and are NOT
    // neutral — the timeout now covers the BODY read, where this client used to
    // clear its timer the moment the head arrived (so a server dribbling bytes
    // was bounded only by the cap), and a declared `content-length` above the
    // cap is refused before any body is read.
    //
    // What the transport does NOT decide is the `Accept` header below. This
    // dialect must accept SSE: the streamable transport lets the SERVER choose,
    // and Entra's MCP server answers every call that way.
    let res: WireResponse;
    try {
        res = await wirePost({
            url: opts.url,
            headers: {
                'Content-Type': 'application/json',
                // Both, because either revision's transport may answer either.
                Accept: 'application/json, text/event-stream',
                'MCP-Protocol-Version': era === 'modern' ? MODERN_VERSION : LATEST_PROTOCOL_VERSION,
                ...mirrored,
                ...(opts.authorization ? { Authorization: opts.authorization } : {}),
            },
            body: JSON.stringify({
                jsonrpc: '2.0',
                id: requestId,
                method,
                ...(sentParams ? { params: sentParams } : {}),
            }),
            timeoutMs,
        });
    } catch (e) {
        throw asMcpClientError(e, method);
    }

    if (!res.ok) {
        const challenge = describeAuthChallenge(res.headers.get('www-authenticate'));
        // A stateless server says why it refused in the body of a 400 or 404,
        // and only those can tell the eras apart; every other failure is
        // reported by its status, and no body is read on that path.
        if (era !== 'modern' || ![400, 404, 405].includes(res.status)) {
            res.discard();
            return { kind: 'refused', status: res.status, reply: null, challenge };
        }
        let reply: JsonRpcResponse | null = null;
        try {
            reply = parseReply(await res.readBody(maxBytes), res.headers.get('content-type') ?? '', requestId);
        } catch {
            reply = null;
        }
        return { kind: 'refused', status: res.status, reply, challenge };
    }

    let text: string;
    try {
        text = await res.readBody(maxBytes);
    } catch (e) {
        throw asMcpClientError(e, method);
    }

    // Streamable HTTP lets a server answer a POST with EITHER `application/json`
    // OR `text/event-stream`, and the choice is the SERVER'S. We send an
    // `Accept` naming both, so refusing to parse one of them was a promise this
    // client did not keep — Microsoft's Entra MCP server answers every call in
    // SSE, and the whole transport failed against it with "non-JSON body".
    const contentType = res.headers.get('content-type') ?? '';
    const payload = contentType.includes('text/event-stream') ? sseReplyTo(text, requestId) : text;

    if (payload === null) {
        // The stream parsed but carried no reply to THIS call. Distinguished
        // from a malformed body because the remedies differ: one is a protocol
        // mismatch, the other is a server that answered something else.
        throw new McpClientError(`MCP server sent no reply to ${method} in its event stream`);
    }

    try {
        return { kind: 'reply', reply: JSON.parse(payload) as JsonRpcResponse };
    } catch {
        // The body is NOT included in the message. It is attacker-influenced
        // text of unknown shape, and an error string is one of the few places
        // in this codebase that reliably reaches a log.
        throw new McpClientError(`MCP server returned a non-JSON body for ${method}`);
    }
}

/** A refusal body read for its JSON-RPC error, or `null` when it holds none. */
function parseReply(text: string, contentType: string, requestId: string): JsonRpcResponse | null {
    const payload = contentType.includes('text/event-stream') ? sseReplyTo(text, requestId) : text;
    if (payload === null) return null;
    const parsed = JSON.parse(payload) as unknown;
    return parsed && typeof parsed === 'object' && 'error' in parsed ? (parsed as JsonRpcResponse) : null;
}

/**
 * The JSON-RPC reply to ONE request, pulled out of an SSE body.
 *
 * Matched on the request id rather than taken as "the first message", because
 * an event stream legitimately carries more than the answer: a server may send
 * `notifications/message` log entries or progress events alongside it, and the
 * first `data:` line is not reliably the reply. Taking the first would work
 * against a quiet server and fail against a chatty one — the kind of bug that
 * shows up only in production, against whichever server talks most.
 *
 * Per the SSE grammar an event is terminated by a blank line and its `data:`
 * lines are joined with newlines. Anything unparseable is skipped rather than
 * fatal: one malformed event must not discard a well-formed reply beside it.
 *
 * Returns `null` when the stream held no reply to this id.
 */
function sseReplyTo(body: string, requestId: string): string | null {
    for (const frame of body.split(/\r?\n\r?\n/)) {
        const data = frame
            .split(/\r?\n/)
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).replace(/^ /, ''))
            .join('\n');
        if (!data) continue;

        try {
            const message = JSON.parse(data) as { id?: unknown };
            if (message.id === requestId) return data;
        } catch {
            continue;
        }
    }
    return null;
}


/** Handshake. Returns the protocol version the server settled on. */
/**
 * The SAFE part of a `WWW-Authenticate` challenge, for an error message.
 *
 * A bare "answered HTTP 401" names nothing an operator can act on. A resource
 * server uses this header to say WHICH credential problem it had — an expired
 * token, a missing scope, an audience it does not serve — and discarding it
 * turned one real 401 into three wrong theories before the cause was found.
 *
 * ── WHAT IS DELIBERATELY NOT INCLUDED ───────────────────────────────────────
 *
 * `error_description`, and for the reason `postToTokenEndpoint` already gives
 * for the identical field on a token response: a description is free text
 * chosen by the far end and can echo request parameters back, so surfacing it
 * puts whatever we sent into our own logs and UI. The `error` TOKEN is a closed
 * vocabulary (`invalid_token`, `insufficient_scope`, …) and carries the
 * diagnosis without the echo. `scope` is included because a scope the server
 * requires is the single most actionable thing it can tell us, and it describes
 * the SERVER's requirements rather than our request.
 *
 * `realm` is dropped as noise, not as a risk.
 *
 * Returns null for an absent or unparseable header — "the server said nothing"
 * and "the server said something I could not read" both mean there is nothing
 * to add, and a half-parsed challenge would be worse than none.
 */
/**
 * The most of a server-supplied string we are willing to repeat.
 *
 * 200 characters, matching `describeAuthChallenge`'s bound below rather than
 * inventing a second number, and control characters removed with the strip the
 * AI and CSP paths already use. Long enough for a real diagnosis ("tool not
 * found", "rate limited, retry in 30s"), short enough that it cannot be used to
 * flood a log line or an error response.
 *
 * Returns a fixed placeholder rather than an empty string when there is nothing
 * usable: `refused tools/call: ` reads like the message was lost on our side,
 * and "the server said nothing" is itself worth knowing.
 */
function boundedServerText(message: unknown): string {
    if (typeof message !== 'string' || message.length === 0) return '(no message)';
    const clean = message.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').trim();
    if (clean.length === 0) return '(no message)';
    return clean.length > 200 ? `${clean.slice(0, 200)}…` : clean;
}

export function describeAuthChallenge(header: string | null | undefined): string | null {
    if (!header) return null;
    const scheme = header.trim().split(/[\s,]/, 1)[0];
    const parts: string[] = [];
    if (scheme) parts.push(scheme);
    for (const name of ['error', 'scope'] as const) {
        // Bounded on purpose: a hostile server could otherwise put a megabyte
        // into a header and have us paste it into every log line.
        const m = new RegExp(`\\b${name}="([^"]{0,200})"`, 'i').exec(header);
        if (m) parts.push(`${name}=${m[1]}`);
    }
    return parts.length > 0 ? parts.join(' ') : null;
}

/**
 * Which protocol a server speaks, for a connection test (#6119).
 *
 * `server/discover` first, the stateless revision's own question. A server
 * that answers it naming 2026-07-28 is stateless and needs no handshake. A
 * handshake-era server does not know the method (or answers in the old shape),
 * and is then asked `initialize`, as before. Either way the endpoint's era is
 * remembered for the calls that follow.
 */
export async function negotiateProtocol(opts: McpClientOptions): Promise<{ protocolVersion: string }> {
    if (rememberedEra(opts.url) !== 'legacy') {
        try {
            const discovered = (await rpc(opts, 'server/discover', {})) as { supportedVersions?: unknown } | undefined;
            const versions = discovered?.supportedVersions;
            if (rememberedEra(opts.url) === 'modern' && Array.isArray(versions) && versions.includes(MODERN_VERSION)) {
                return { protocolVersion: MODERN_VERSION };
            }
        } catch (e) {
            // Method-not-found is a handshake server that has never heard of
            // the stateless revision. Anything else is a real failure.
            if (!(e instanceof McpClientError) || e.code !== -32601) throw e;
        }
        rememberEra(opts.url, 'legacy');
    }

    const result = (await rpc(opts, 'initialize', {
        protocolVersion: LATEST_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: CLIENT_INFO,
    })) as { protocolVersion?: unknown } | undefined;

    const version = typeof result?.protocolVersion === 'string' ? result.protocolVersion : null;
    if (!version) {
        throw new McpClientError('MCP server did not name a protocol version at initialize');
    }
    return { protocolVersion: version };
}

export interface AdvertisedTools {
    /** The descriptors with a usable name, in the order the server listed them. */
    tools: McpToolDescriptor[];
    /**
     * How many descriptors were refused for their name: not a string, empty,
     * longer than `MCP_TOOL_NAME_MAX_LENGTH`, or carrying an
     * `UNSAFE_NAME_CHARACTER`. A COUNT, never the names. A refused name is
     * exactly the text this bound exists to keep out of our logs, audit rows
     * and screens.
     */
    refusedNames: number;
    /**
     * The catalogue we read is INCOMPLETE (#5311).
     *
     * Set when the server kept offering a `nextCursor` past
     * `TOOLS_LIST_MAX_PAGES`, or repeated a cursor we had already followed. In
     * both cases some of its tools were never read, so the caller must not
     * present the list as everything the server advertises — the whole point of
     * following the cursor is that a tool nobody can see cannot be granted.
     */
    truncated: boolean;
}

/**
 * A code point that changes how a name READS, or breaks it across lines,
 * without being visible text:
 *
 *   - `Cc`  controls, C0 and C1 and DEL; `\n` `\r` `\t` `NUL` among them
 *   - `Zl` `Zp`  U+2028 and U+2029, line breaks that are not `\n`
 *   - `Cf`  format characters: bidi overrides and isolates, LRM/RLM, zero-width
 *           space and joiners, BOM, soft hyphen, tag characters
 *   - `Default_Ignorable_Code_Point`  what Unicode says renders as nothing,
 *           which adds variation selectors, Hangul fillers and CGJ to `Cf`
 *   - `Cs`  a lone surrogate: not a character, and UTF-8 encodes every one as
 *           U+FFFD, so two different names would be stored as one
 *
 * Every other printable character is accepted, `/` `:` spaces and non-Latin
 * scripts included (owner decision, 2026-10-25): refusing a name hides that
 * tool and strands any grant or pin on it, and a real server may already use
 * them. The specification's recommended set is narrower and was not adopted.
 */
const UNSAFE_NAME_CHARACTER = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;

/**
 * A name this deployment will key on: a string of 1 to 128 UTF-16 units with no
 * `UNSAFE_NAME_CHARACTER`.
 *
 * Nothing bounded an advertised name before #4238. The per-connection caps
 * bound how MANY tools are read and the byte cap bounds the whole response, so
 * one tool's name could be most of a megabyte. That text became the qualified
 * name everywhere downstream, including the `source` of a hash-chained audit
 * row that streams to the tenant's SIEM, and every screen and export that
 * prints it as text.
 */
function isUsableToolName(name: unknown): name is string {
    return (
        typeof name === 'string' &&
        name.length > 0 &&
        name.length <= MCP_TOOL_NAME_MAX_LENGTH &&
        !UNSAFE_NAME_CHARACTER.test(name)
    );
}

/**
 * THEIR catalogue, which is not an allowlist.
 *
 * What comes back is whatever the remote server chooses to advertise, and it
 * can change between calls. Nothing here may be called on the strength of
 * appearing in this list: it is the input to a PIN that a human approves, and
 * the pin is what makes a tool reachable.
 *
 * A descriptor whose name is unusable is REFUSED here, at the one place every
 * advertised name enters, rather than truncated. Two long names sharing a
 * prefix would truncate to one name, and a pin or grant keyed on that name
 * would then belong to whichever tool came first. The refusals are counted so
 * the caller can say that tools were left out.
 */
/**
 * How many `tools/list` pages we will follow before giving up (#5311).
 *
 * Bounded for the reason every other walk in this codebase is — `listSites` and
 * `getDelta` in the SharePoint client both take a `maxPages` — because the
 * cursor comes from the far end and a server that always returns one would
 * otherwise page for ever.
 *
 * 20 pages against the per-connection cap of `MAX_EXTERNAL_TOOLS` is far more
 * than any real catalogue needs: the cap truncates the list long before this
 * does.
 */
const TOOLS_LIST_MAX_PAGES = 20;

export async function listTools(opts: McpClientOptions): Promise<AdvertisedTools> {
    const tools: McpToolDescriptor[] = [];
    let refusedNames = 0;
    let truncated = false;
    let cursor: string | undefined;
    const seenCursors = new Set<string>();

    for (let page = 0; ; page++) {
        // ═══ FOLLOW nextCursor — A SERVER MAY LIST MORE THAN ONE PAGE ═══
        //
        // This read one page and dropped `nextCursor` on the floor. Against a
        // server that paginates its catalogue, every tool on a later page was
        // invisible: never offered for pinning or granting, and nothing said
        // so — `refusedNames` counts bad names, not missing pages.
        const result = (await rpc(opts, 'tools/list', cursor ? { cursor } : undefined)) as
            | { tools?: unknown; nextCursor?: unknown }
            | undefined;
        const advertised: unknown[] = Array.isArray(result?.tools) ? result.tools : [];
        for (const descriptor of advertised) {
            if (isUsableToolName((descriptor as { name?: unknown } | null)?.name)) {
                tools.push(descriptor as McpToolDescriptor);
            } else {
                refusedNames++;
            }
        }

        const next = result?.nextCursor;
        // Anything but a non-empty string ENDS the walk. The spec says a string
        // or absent; treating a number or an object as "keep going" would hand
        // the far end a way to make us loop on a value we cannot even send.
        if (typeof next !== 'string' || next.length === 0) break;

        // A cursor we have already followed means the server is not advancing.
        // The page bound would stop it eventually; this stops it at once and,
        // more importantly, reports the catalogue as incomplete rather than
        // letting the bound look like a natural end.
        if (seenCursors.has(next)) {
            truncated = true;
            break;
        }
        if (page + 1 >= TOOLS_LIST_MAX_PAGES) {
            truncated = true;
            break;
        }
        seenCursors.add(next);
        cursor = next;
    }

    return { tools, refusedNames, truncated };
}

/** Call one tool. Authority is the caller's problem — see the header. */
export async function callTool(
    opts: McpClientOptions,
    name: string,
    args: Record<string, unknown>,
): Promise<McpToolResult> {
    const result = (await rpc(opts, 'tools/call', { name, arguments: args })) as McpToolResult;
    return result;
}
