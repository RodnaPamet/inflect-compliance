/**
 * THE HTTP+JSON BINDING, AS A TRANSLATION (#6124, owner decisions 2026-12-06).
 *
 * A2A v1.0 defines a REST binding (`specification.md` §11): the same
 * operations as JSON-RPC, as resources (`POST /message:send`,
 * `GET /tasks/{id}`, …), with `google.rpc.Status` errors. It is a second
 * DOOR, and the rule for a second door is that it holds nothing of its own:
 * every check the JSON-RPC endpoint makes is `handleInboundA2a`'s, so this
 * module only translates. A REST request becomes the v1.0 JSON-RPC request it
 * means, the core decides everything, and its answer is translated back.
 *
 * **Host consumers only** (owner decision 2026-12-06). A pinned peer's every
 * message carries a receipt over its exact JSON-RPC body, and a `GET` has no
 * body to sign; admitting peers would have meant a second signed contract.
 * The core refuses any credential but a host consumer's on this binding
 * (`binding: 'HTTP+JSON'`), and only the v1.0 card lists the interface.
 *
 * **v1.0 only.** The paths are v1.0's; v0.3's REST transport spelled them
 * differently. An absent `A2A-Version` is read as 1.0 here, and any other
 * version is refused with the spec's `VersionNotSupportedError`.
 *
 * Pure: no I/O. The route (`api/a2a/[tenantSlug]/rest/[...path]`) reads the
 * request and calls the core.
 */
import { randomUUID } from 'node:crypto';

/** The content type §11.1 names for requests and answers. */
export const A2A_REST_CONTENT_TYPE = 'application/a2a+json';

/** The interface's path under the tenant's A2A endpoint. */
export const A2A_REST_SEGMENT = 'rest';

export type A2aRestMethod = 'GET' | 'POST' | 'DELETE';

/** A REST request, as the JSON-RPC request it means, or the answer for a path that names no operation. */
export type A2aRestRoute =
    | { readonly ok: true; readonly body: string }
    | { readonly ok: false; readonly status: 400 | 404 | 405 };

/**
 * The fixed id of a `message:send` or `message:stream` request. Fixed so that
 * the same body under the same token is still a REPLAY, as it is at the
 * JSON-RPC endpoint (`HostConsumerMessage`'s unique digest); every read gets
 * a fresh id, because polling `GET /tasks/{id}` is how REST asks again.
 */
export const A2A_REST_SEND_RPC_ID = 'a2a-rest';

/** Query parameters the spec gives as numbers (§11.5). */
const NUMERIC_QUERY = new Set(['historyLength', 'pageSize']);

function queryParams(query: URLSearchParams): Record<string, unknown> | null {
    const out: Record<string, unknown> = {};
    for (const key of new Set(query.keys())) {
        const values = query.getAll(key);
        if (values.length !== 1) return null;
        const v = values[0];
        if (NUMERIC_QUERY.has(key)) {
            if (!/^\d{1,6}$/.test(v)) return null;
            out[key] = Number(v);
        } else {
            out[key] = v;
        }
    }
    return out;
}

const envelope = (id: string, method: string, params: string): string =>
    `{"jsonrpc":"2.0","id":${JSON.stringify(id)},"method":${JSON.stringify(method)},"params":${params}}`;

/**
 * The JSON-RPC request a REST call means. `segments` are the path after the
 * interface's URL; a leading segment equal to the tenant is the proto's
 * `/{tenant}/…` binding and is dropped. A POST's body is placed into `params`
 * as received, so the core stores and digests the bytes the caller sent.
 */
export function restToJsonRpc(args: {
    readonly method: A2aRestMethod;
    readonly segments: readonly string[];
    readonly query: URLSearchParams;
    readonly body: string;
    readonly tenant: string;
}): A2aRestRoute {
    const segments = args.segments[0] === args.tenant ? args.segments.slice(1) : [...args.segments];
    const query = queryParams(args.query);
    if (!query) return { ok: false, status: 404 };
    const read = (rpcMethod: string, params: Record<string, unknown>): A2aRestRoute => ({
        ok: true,
        body: envelope(`a2a-rest-${randomUUID()}`, rpcMethod, JSON.stringify({ ...query, ...params })),
    });
    const post = (rpcMethod: string, id: string, extra: Record<string, unknown> | null): A2aRestRoute => {
        if (extra === null) {
            // The body IS the request message, placed as received. It must be
            // one whole JSON value first: spliced into the envelope, a body
            // such as `{}, "method": "GetTask"` would otherwise add members
            // to it, and JSON.parse keeps the last of a repeated name.
            if (args.body.trim() === '') return { ok: true, body: envelope(id, rpcMethod, 'null') };
            try {
                JSON.parse(args.body);
            } catch {
                return { ok: false, status: 400 };
            }
            return { ok: true, body: envelope(id, rpcMethod, args.body) };
        }
        return { ok: true, body: envelope(id, rpcMethod, JSON.stringify(extra)) };
    };
    const [first, second, third, fourth] = segments;
    const only = (n: number) => segments.length === n;

    if (only(1) && (first === 'message:send' || first === 'message:stream')) {
        if (args.method !== 'POST') return { ok: false, status: 405 };
        return post(first === 'message:send' ? 'SendMessage' : 'SendStreamingMessage', A2A_REST_SEND_RPC_ID, null);
    }
    if (only(1) && first === 'extendedAgentCard') {
        if (args.method !== 'GET') return { ok: false, status: 405 };
        return read('GetExtendedAgentCard', {});
    }
    if (only(1) && first === 'tasks') {
        if (args.method !== 'GET') return { ok: false, status: 405 };
        return read('ListTasks', {});
    }
    if (only(2) && first === 'tasks' && second) {
        const [id, verb] = second.split(':');
        if (!id) return { ok: false, status: 404 };
        if (verb === undefined) {
            if (args.method !== 'GET') return { ok: false, status: 405 };
            return read('GetTask', { id });
        }
        if (verb === 'cancel') {
            if (args.method !== 'POST') return { ok: false, status: 405 };
            return post('CancelTask', `a2a-rest-${randomUUID()}`, { id });
        }
        if (verb === 'subscribe') {
            // §5.3 says POST, the proto's annotation GET; both are the spec's.
            if (args.method === 'DELETE') return { ok: false, status: 405 };
            return read('SubscribeToTask', { id });
        }
        return { ok: false, status: 404 };
    }
    if ((only(3) || only(4)) && first === 'tasks' && second && third === 'pushNotificationConfigs') {
        // A host consumer gets no push: the core refuses each of these with the
        // spec's PushNotificationNotSupportedError, and the translation only
        // has to name the operation.
        if (only(3)) {
            if (args.method === 'POST') return post('CreateTaskPushNotificationConfig', `a2a-rest-${randomUUID()}`, { taskId: second });
            if (args.method === 'GET') return read('ListTaskPushNotificationConfigs', { id: second });
            return { ok: false, status: 405 };
        }
        if (args.method === 'GET') return read('GetTaskPushNotificationConfig', { id: second, pushNotificationConfigId: fourth });
        if (args.method === 'DELETE') {
            return read('DeleteTaskPushNotificationConfig', { id: second, pushNotificationConfigId: fourth });
        }
        return { ok: false, status: 405 };
    }
    return { ok: false, status: 404 };
}

// ── Answers ────────────────────────────────────────────────────────────────

/**
 * The A2A error a refusal is, where it is one of the spec's (§5.4): the HTTP
 * status the REST binding gives it, its canonical status name, and the
 * `ErrorInfo.reason`. Every other refusal stays what the JSON-RPC endpoint
 * makes it: its status, and no reason (pinning rule 7, the reason goes to the
 * audit row).
 */
const SPEC_ERRORS: Readonly<Record<string, { readonly http: number; readonly status: string; readonly reason: string; readonly message: string }>> = {
    TASK_NOT_FOUND: { http: 404, status: 'NOT_FOUND', reason: 'TASK_NOT_FOUND', message: 'The task does not exist or is not this caller\'s.' },
    UnsupportedOperationError: {
        http: 400,
        status: 'FAILED_PRECONDITION',
        reason: 'UNSUPPORTED_OPERATION',
        message: 'This operation is not supported by this agent.',
    },
    PushNotificationNotSupportedError: {
        http: 400,
        status: 'FAILED_PRECONDITION',
        reason: 'PUSH_NOTIFICATION_NOT_SUPPORTED',
        message: 'This agent sends this caller no push notifications.',
    },
    VersionNotSupportedError: {
        http: 400,
        status: 'FAILED_PRECONDITION',
        reason: 'VERSION_NOT_SUPPORTED',
        message: 'This interface speaks A2A 1.0.',
    },
};

/** google.rpc.Code names for the statuses the core answers with. */
function canonicalStatus(http: number): string {
    switch (http) {
        case 400:
            return 'INVALID_ARGUMENT';
        case 401:
            return 'UNAUTHENTICATED';
        case 403:
            return 'PERMISSION_DENIED';
        case 404:
            return 'NOT_FOUND';
        case 405:
            return 'UNIMPLEMENTED';
        case 409:
            return 'ALREADY_EXISTS';
        case 413:
        case 429:
            return 'RESOURCE_EXHAUSTED';
        case 503:
            return 'UNAVAILABLE';
        default:
            return http >= 500 ? 'INTERNAL' : 'UNKNOWN';
    }
}

/**
 * A refusal as `google.rpc.Status` sees it, shared by the REST and gRPC
 * bindings (§5.4): the HTTP status, the canonical code name, the message, and
 * the `ErrorInfo.reason` when the refusal is one of the spec's errors. Any
 * other refusal names no reason and says only "Refused.".
 */
export interface A2aRefusalStatus {
    readonly http: number;
    readonly status: string;
    readonly message: string;
    readonly reason: string | null;
}

/** The domain every A2A `ErrorInfo` names (§10.6, §11.6). */
export const A2A_ERROR_DOMAIN = 'a2a-protocol.org';

export function a2aRefusalStatus(http: number, outcome: string | null): A2aRefusalStatus {
    const spec = outcome ? SPEC_ERRORS[outcome] : undefined;
    if (spec) return { http: spec.http, status: spec.status, message: spec.message, reason: spec.reason };
    return { http, status: canonicalStatus(http), message: 'Refused.', reason: null };
}

/** A `google.rpc.Status` error body (§11.6), and the HTTP status it goes with. */
export function restError(http: number, outcome: string | null): { readonly status: number; readonly body: string } {
    const refused = a2aRefusalStatus(http, outcome);
    const error = refused.reason === null
        ? { code: refused.http, status: refused.status, message: refused.message }
        : {
            code: refused.http,
            status: refused.status,
            message: refused.message,
            details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: refused.reason, domain: A2A_ERROR_DOMAIN }],
        };
    return { status: refused.http, body: JSON.stringify({ error }) };
}

/**
 * The `result` of the core's 200 answer, or `undefined` when the answer is
 * not a JSON-RPC result (which no binding passes on).
 */
export function a2aResultOf(res: { readonly status: number; readonly body: string }): unknown {
    if (res.status !== 200) return undefined;
    try {
        const parsed = JSON.parse(res.body) as { result?: unknown };
        return parsed && typeof parsed === 'object' && 'result' in parsed ? parsed.result : undefined;
    } catch {
        return undefined;
    }
}

/**
 * The core's JSON-RPC answer as a REST one: the `result` alone on success,
 * `google.rpc.Status` otherwise. `outcome` is the core's own label for the
 * answer; it decides only whether a refusal is one of the spec's errors.
 */
export function restAnswer(res: { readonly status: number; readonly body: string; readonly outcome: string }): {
    readonly status: number;
    readonly body: string;
} {
    if (res.status === 200) {
        const result = a2aResultOf(res);
        return result === undefined ? restError(500, null) : { status: 200, body: JSON.stringify(result) };
    }
    return restError(res.status, res.outcome);
}

/**
 * The `result` of each event in the core's SSE stream, in order. The core
 * frames every event on one line (`sseEvent`), so an event is a `data:` line
 * then a blank line. A keep-alive comment yields `null`; the iteration ENDS at
 * the first event that is not a result, which is never passed on.
 */
export async function* a2aStreamResults(source: ReadableStream<Uint8Array>): AsyncGenerator<unknown | null> {
    const decoder = new TextDecoder();
    const reader = source.getReader();
    let buffered = '';
    try {
        for (;;) {
            const { value, done } = await reader.read();
            if (done) return;
            buffered += decoder.decode(value, { stream: true });
            let end: number;
            while ((end = buffered.indexOf('\n\n')) !== -1) {
                const event = buffered.slice(0, end);
                buffered = buffered.slice(end + 2);
                const data = event.split('\n').find((line) => line.startsWith('data: '));
                if (!data) {
                    if (event.split('\n').every((line) => line.startsWith(':'))) yield null;
                    continue;
                }
                let result: unknown;
                try {
                    result = (JSON.parse(data.slice('data: '.length)) as { result?: unknown }).result;
                } catch {
                    result = undefined;
                }
                if (result === undefined || result === null) return;
                yield result;
            }
        }
    } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
    }
}

/**
 * A stream's SSE events as REST's: each `data:` line carries the JSON-RPC
 * result alone (§11.7). The core frames every event on one line (`sseEvent`),
 * so an event is a `data:` line followed by a blank line. A keep-alive comment
 * passes through; anything else that is not a result ends the stream rather
 * than being passed on, and a peer's `id:` line never reaches here (the
 * binding admits host consumers only, who get none).
 */
export function restEventStream(source: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let buffered = '';
    return source.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
                buffered += decoder.decode(chunk, { stream: true });
                let end: number;
                while ((end = buffered.indexOf('\n\n')) !== -1) {
                    const event = buffered.slice(0, end);
                    buffered = buffered.slice(end + 2);
                    const data = event.split('\n').find((line) => line.startsWith('data: '));
                    if (!data) {
                        // A keep-alive comment (`:`) carries nothing; it is
                        // passed on, or a proxy would close an idle stream.
                        if (event.split('\n').every((line) => line.startsWith(':'))) {
                            controller.enqueue(encoder.encode(`${event}\n\n`));
                        }
                        continue;
                    }
                    let result: unknown;
                    try {
                        result = (JSON.parse(data.slice('data: '.length)) as { result?: unknown }).result;
                    } catch {
                        result = undefined;
                    }
                    if (result === undefined) {
                        controller.terminate();
                        return;
                    }
                    controller.enqueue(encoder.encode(`data: ${JSON.stringify(result)}\n\n`));
                }
            },
        }),
    );
}
