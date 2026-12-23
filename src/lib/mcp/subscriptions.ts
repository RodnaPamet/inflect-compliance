/**
 * MCP `subscriptions/listen` (#6121), the 2026-07-28 notification stream.
 *
 * The owner's choice of 2026-12-05 is FRAMEWORK COVERAGE: a client may be told
 * when the resources list changes (a framework installed) and when a resource
 * it names changes (a framework's requirement coverage, or the catalogue). The
 * server honours nothing else, and the acknowledgement says so: tool and prompt
 * list changes are omitted from it.
 *
 * ## How a change is seen
 *
 * By READING. Every poll re-reads each subscribed resource through the resource
 * callbacks the route supplies, which are the gated `resources/read` path, and
 * compares a SHA-256 of what came back. Three properties follow from that and
 * are the reason it is built this way rather than on a change feed:
 *
 *   - a notification can never tell the client more than a read would, because
 *     it IS a read whose content is withheld;
 *   - the gate runs on every poll, so a kill switch, a tripped breaker, a
 *     revoked key, a suspended agent or a lost scope ends the stream at the
 *     next poll, with the gate's own error as the listen request's response;
 *   - a poll spends the agent's policy-card budget like any read, so a stream
 *     cannot read for free.
 *
 * ## Bounds
 *
 * At most `MAX_SUBSCRIBED_URIS` URIs, each one `resources/list` names when the
 * stream opens (a URI it does not name is left out of the acknowledgement); a
 * poll every `POLL_INTERVAL_MS`; a keep-alive comment between polls; and a
 * stream that ends itself after `MAX_STREAM_MS` with the graceful
 * `subscriptions/listen` result, after which the client re-opens it. The route
 * caps how many one key holds open at once.
 */
import { createHash } from 'crypto';

import {
    rpcError,
    rpcSuccess,
    RpcErrorCode,
    SERVER_INFO,
    META_SERVER_INFO,
    type JsonRpcId,
    type JsonRpcResponse,
} from './protocol';

export const META_SUBSCRIPTION_ID = 'io.modelcontextprotocol/subscriptionId';

/** The `notifications` filter of a listen request (and of its acknowledgement). */
export interface SubscriptionFilter {
    toolsListChanged?: boolean;
    promptsListChanged?: boolean;
    resourcesListChanged?: boolean;
    resourceSubscriptions?: string[];
}

export const MAX_SUBSCRIBED_URIS = 10;
const MAX_URI_LENGTH = 512;
export const POLL_INTERVAL_MS = 30_000;
export const KEEPALIVE_INTERVAL_MS = 15_000;
export const MAX_STREAM_MS = 10 * 60_000;

/** What a stream reads through: the gated resource callbacks. */
export interface SubscriptionSource {
    listResourceUris: () => Promise<string[]>;
    readResourceText: (uri: string) => Promise<string>;
}

/**
 * The filter of a listen request, validated in shape; `null` when malformed.
 * Too many URIs, a URI past the bound or a non-boolean flag is malformed, not
 * silently trimmed: the client would otherwise believe it subscribed to more
 * than it did.
 */
export function listenFilterOf(params: unknown): SubscriptionFilter | null {
    if (!params || typeof params !== 'object') return null;
    const raw = (params as { notifications?: unknown }).notifications;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const n = raw as Record<string, unknown>;
    const filter: SubscriptionFilter = {};
    for (const flag of ['toolsListChanged', 'promptsListChanged', 'resourcesListChanged'] as const) {
        if (n[flag] === undefined) continue;
        if (typeof n[flag] !== 'boolean') return null;
        filter[flag] = n[flag] as boolean;
    }
    if (n.resourceSubscriptions !== undefined) {
        const uris = n.resourceSubscriptions;
        if (!Array.isArray(uris) || uris.length > MAX_SUBSCRIBED_URIS) return null;
        if (!uris.every((u) => typeof u === 'string' && u.length > 0 && u.length <= MAX_URI_LENGTH)) {
            return null;
        }
        filter.resourceSubscriptions = [...new Set(uris as string[])];
    }
    return filter;
}

function fingerprint(text: string): string {
    return createHash('sha256').update(text).digest('hex');
}

function listFingerprint(uris: readonly string[]): string {
    return fingerprint(JSON.stringify([...uris].sort()));
}

/** A notification on the stream, carrying the subscription id in `_meta`. */
function notification(
    id: JsonRpcId,
    method: string,
    params: Record<string, unknown> = {},
): Record<string, unknown> {
    return { jsonrpc: '2.0', method, params: { ...params, _meta: { [META_SUBSCRIPTION_ID]: id } } };
}

/** The graceful end: the listen request's own result, naming the subscription. */
export function listenClosedResult(id: JsonRpcId): JsonRpcResponse {
    return rpcSuccess(id, {
        resultType: 'complete',
        _meta: { [META_SUBSCRIPTION_ID]: id, [META_SERVER_INFO]: SERVER_INFO },
    });
}

/** What the stream starts from: the acknowledged filter and the baseline it compares against. */
export interface ListenBaseline {
    acknowledged: SubscriptionFilter;
    listPrint: string | null;
    prints: Map<string, string>;
}

/**
 * Decide what is honoured and read the baseline, BEFORE any stream exists. A
 * gate refusal here throws, and the route answers it as an ordinary JSON-RPC
 * error rather than opening a stream that would close at once.
 */
export async function openListenBaseline(
    filter: SubscriptionFilter,
    source: SubscriptionSource,
): Promise<ListenBaseline> {
    const wantsUris = (filter.resourceSubscriptions ?? []).length > 0;
    const listed = filter.resourcesListChanged || wantsUris ? await source.listResourceUris() : [];
    const known = new Set(listed);
    const uris = (filter.resourceSubscriptions ?? []).filter((u) => known.has(u));
    const prints = new Map<string, string>();
    for (const uri of uris) prints.set(uri, fingerprint(await source.readResourceText(uri)));
    const acknowledged: SubscriptionFilter = {
        ...(filter.resourcesListChanged ? { resourcesListChanged: true } : {}),
        ...(uris.length > 0 ? { resourceSubscriptions: uris } : {}),
    };
    return {
        acknowledged,
        listPrint: filter.resourcesListChanged ? listFingerprint(listed) : null,
        prints,
    };
}

/** The stream's outlet, and its clock; the route supplies real ones, a test fake ones. */
export interface ListenIo {
    send: (message: unknown) => void;
    comment: () => void;
    /** Resolves after `ms`, or as soon as `signal` aborts. */
    sleep: (ms: number, signal: AbortSignal) => Promise<void>;
    now: () => number;
    signal: AbortSignal;
}

export type ListenEnd = 'ended' | 'aborted' | 'refused';

/**
 * Run an acknowledged stream to its end. The acknowledgement is the first
 * message, as the specification requires. Then, until the client goes, the
 * server stops it or `MAX_STREAM_MS` passes: a keep-alive comment between
 * polls, and on each poll a `resources/list_changed` and a `resources/updated`
 * per URI whose read changed.
 *
 * A read that throws ends the stream with that error as the listen request's
 * response ('refused'). Nothing is sent after the client aborts.
 */
export async function runListenStream(
    id: JsonRpcId,
    baseline: ListenBaseline,
    source: SubscriptionSource,
    io: ListenIo,
    toRpcError: (err: unknown) => JsonRpcResponse = () =>
        rpcError(id, RpcErrorCode.InternalError, 'Internal error'),
): Promise<ListenEnd> {
    io.send(
        notification(id, 'notifications/subscriptions/acknowledged', {
            notifications: baseline.acknowledged,
        }),
    );
    const watching = baseline.listPrint !== null || baseline.prints.size > 0;
    const started = io.now();
    let lastPoll = started;
    let listPrint = baseline.listPrint;

    while (!io.signal.aborted) {
        const elapsed = io.now() - started;
        if (elapsed >= MAX_STREAM_MS) break;
        await io.sleep(Math.min(KEEPALIVE_INTERVAL_MS, MAX_STREAM_MS - elapsed), io.signal);
        if (io.signal.aborted) return 'aborted';
        if (!watching || io.now() - lastPoll < POLL_INTERVAL_MS) {
            io.comment();
            continue;
        }
        lastPoll = io.now();
        try {
            if (listPrint !== null) {
                const next = listFingerprint(await source.listResourceUris());
                if (next !== listPrint) {
                    listPrint = next;
                    if (io.signal.aborted) return 'aborted';
                    io.send(notification(id, 'notifications/resources/list_changed'));
                }
            }
            for (const [uri, print] of baseline.prints) {
                const next = fingerprint(await source.readResourceText(uri));
                if (next === print) continue;
                baseline.prints.set(uri, next);
                if (io.signal.aborted) return 'aborted';
                io.send(notification(id, 'notifications/resources/updated', { uri }));
            }
        } catch (err) {
            if (io.signal.aborted) return 'aborted';
            io.send(toRpcError(err));
            return 'refused';
        }
    }
    if (io.signal.aborted) return 'aborted';
    io.send(listenClosedResult(id));
    return 'ended';
}

/** An abortable `setTimeout`, cleared on abort so a closed stream holds no timer. */
export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
        if (signal.aborted) return resolve();
        const timer = setTimeout(done, ms);
        function done() {
            clearTimeout(timer);
            signal.removeEventListener('abort', done);
            resolve();
        }
        signal.addEventListener('abort', done, { once: true });
    });
}
