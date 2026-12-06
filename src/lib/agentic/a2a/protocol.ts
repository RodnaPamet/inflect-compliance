/**
 * The A2A wire shapes this build speaks, and nothing else (#3679).
 *
 * A2A is JSON-RPC 2.0 over HTTPS. This module parses what a peer sends Inflect
 * and builds what Inflect sends a peer, against CLOSED method sets — the A2A
 * counterpart of the legacy-access client's `CLIENT_METHODS`
 * (`docs/a2a-threat-model.md` O4 E). The MCP clients cannot send an A2A method
 * and this cannot send `tools/*`.
 *
 * ## What is refused, and why each is a refusal rather than a skip
 *
 *  - A FILE part. It carries bytes or a URI, and a URI is an address the peer
 *    chose for Inflect to dial (R10). Nothing here dials one.
 *  - A push-notification URL the peer chose. Inflect dials only the ONE URL a
 *    person in this workspace set for the peer (`PeerAgent.pushUrl`, #6123),
 *    so a push configuration is PARSED here and the handler accepts it only
 *    when its URL equals that one (O6 I). One that asks for authentication
 *    credentials is refused: a push is signed instead.
 *  - Every method outside the closed set. Streaming (`message/stream`,
 *    `tasks/resubscribe`) is in it since #6123, bounded per caller and in
 *    duration by `stream.ts`.
 *  - Text over `A2A_MAX_TEXT_CHARS` and data that is not a flat map of short
 *    strings. A task is a request for work, not a payload (R20).
 *
 * Dropping any of these silently would hand a peer a request that means
 * something other than what it sent; refusing names the shape.
 *
 * This module is PURE: no I/O, no Prisma.
 */
import { z } from 'zod';

import type { A2aMethod } from './receipt';
import { v1ConfigurationToV03, v1MessageToV03 } from './v1-wire';

/**
 * The methods a peer may send Inflect. `tasks/list` (#6122, owner decision
 * 2026-12-05) lists the tasks THAT peer started, and is a pinned peer's only:
 * the host-consumer path refuses it. `message/stream` and `tasks/resubscribe`
 * (#6123, owner decision 2026-12-06) are `message/send` and `tasks/get`
 * answered as a stream, for a pinned peer and a host consumer alike.
 */
export const A2A_INBOUND_METHODS: ReadonlySet<A2aMethod> = new Set<A2aMethod>([
    'message/send',
    'tasks/get',
    'tasks/list',
    'message/stream',
    'tasks/resubscribe',
    'tasks/pushNotificationConfig/set',
    'tasks/pushNotificationConfig/get',
    'tasks/pushNotificationConfig/list',
    'tasks/pushNotificationConfig/delete',
    'agent/getAuthenticatedExtendedCard',
]);

/**
 * The methods Inflect's client may send a peer. Results come back on the send,
 * and `tasks/get` asks after a task the peer accepted and had not finished
 * (#3743): a read, never a write.
 */
export const A2A_CLIENT_METHODS: ReadonlySet<A2aMethod> = new Set<A2aMethod>(['message/send', 'tasks/get']);

/** A request body over this is refused before it is parsed (R4, I1 D). */
export const A2A_MAX_BODY_BYTES = 64 * 1024;

/** A response body from a peer is read with this cap, which aborts. */
export const A2A_MAX_RESPONSE_BYTES = 256 * 1024;

/** All text parts of one message, together. */
export const A2A_MAX_TEXT_CHARS = 16_000;

/** A data part: at most this many keys, each value a string of at most this length. */
export const A2A_MAX_DATA_KEYS = 16;
export const A2A_MAX_DATA_VALUE_CHARS = 512;

const TextPart = z.object({ kind: z.literal('text'), text: z.string(), metadata: z.unknown().optional() }).strict();
const DataPart = z
    .object({ kind: z.literal('data'), data: z.record(z.string(), z.unknown()), metadata: z.unknown().optional() })
    .strict();
const AnyPart = z.object({ kind: z.string() }).passthrough();

const MessageSchema = z
    .object({
        kind: z.literal('message'),
        role: z.enum(['user', 'agent']),
        messageId: z.string().min(1).max(128),
        contextId: z.string().min(1).max(128).optional(),
        taskId: z.string().min(1).max(128).optional(),
        parts: z.array(AnyPart).min(1).max(32),
        metadata: z.record(z.string(), z.unknown()).optional(),
        referenceTaskIds: z.array(z.string().max(128)).max(8).optional(),
        extensions: z.array(z.string().max(256)).max(8).optional(),
    })
    .strict();

/**
 * A push configuration as a peer sends it (A2A `PushNotificationConfig`).
 * `authentication` is refused rather than ignored: it names credentials for
 * Inflect to present, and a push is signed with the workspace's key instead.
 */
const PushConfigSchema = z
    .object({
        id: z.string().min(1).max(128).optional(),
        url: z.string().min(1).max(2048),
        token: z.string().min(1).max(512).optional(),
        authentication: z.unknown().optional(),
    })
    .strict();

export interface A2aPushConfig {
    readonly id: string | null;
    readonly url: string;
    readonly token: string | null;
}

/** A push configuration's shape, or `null` when it is refused. */
function pushConfigOf(raw: unknown): A2aPushConfig | null {
    const p = PushConfigSchema.safeParse(raw);
    if (!p.success || p.data.authentication !== undefined) return null;
    return { id: p.data.id ?? null, url: p.data.url, token: p.data.token ?? null };
}

const SetPushParamsSchema = z
    .object({ taskId: z.string().min(1).max(128), pushNotificationConfig: z.unknown() })
    .strict();
const PushConfigRefParamsSchema = z
    .object({
        id: z.string().min(1).max(128),
        pushNotificationConfigId: z.string().min(1).max(128).optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
    })
    .strict();

const SendParamsSchema = z
    .object({
        message: MessageSchema,
        configuration: z
            .object({
                blocking: z.boolean().optional(),
                acceptedOutputModes: z.array(z.string().max(128)).max(16).optional(),
                historyLength: z.number().int().min(0).max(100).optional(),
                pushNotificationConfig: z.unknown().optional(),
            })
            .strict()
            .optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
    })
    .strict();

const GetParamsSchema = z
    .object({
        id: z.string().min(1).max(128),
        historyLength: z.number().int().min(0).max(100).optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
    })
    .strict();

/** How far back a peer may list its tasks: thirty days (owner decision, 2026-12-05). */
export const A2A_TASK_LIST_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
/** The page size when a peer names none, and the most it may name (A2A v1.0 `ListTasksRequest`). */
export const A2A_TASK_LIST_DEFAULT_PAGE = 50;
export const A2A_TASK_LIST_MAX_PAGE = 100;

/** The v0.3 task states, and their v1.0 spellings, either of which a status filter may name. */
const TASK_STATE_FILTER: Readonly<Record<string, A2aTaskState>> = {
    submitted: 'submitted',
    working: 'working',
    'input-required': 'input-required',
    completed: 'completed',
    canceled: 'canceled',
    failed: 'failed',
    rejected: 'rejected',
    TASK_STATE_SUBMITTED: 'submitted',
    TASK_STATE_WORKING: 'working',
    TASK_STATE_INPUT_REQUIRED: 'input-required',
    TASK_STATE_COMPLETED: 'completed',
    TASK_STATE_CANCELED: 'canceled',
    TASK_STATE_FAILED: 'failed',
    TASK_STATE_REJECTED: 'rejected',
};

/**
 * `tasks/list`'s params: the A2A v1.0 `ListTasksRequest` members, in its JSON
 * spelling. `historyLength`, `includeArtifacts` and `tenant` are accepted and
 * ignored: a listed task carries its id, context and state only (owner
 * decision, 2026-12-05), and the answer text is `tasks/get`'s, one task at a
 * time, through the egress guard.
 */
const ListParamsSchema = z
    .object({
        tenant: z.string().max(256).optional(),
        contextId: z.string().min(1).max(128).optional(),
        status: z.string().max(64).optional(),
        pageSize: z.number().int().min(1).max(A2A_TASK_LIST_MAX_PAGE).optional(),
        pageToken: z.string().max(512).optional(),
        historyLength: z.number().int().min(0).max(100).optional(),
        statusTimestampAfter: z.string().datetime({ offset: true }).optional(),
        includeArtifacts: z.boolean().optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
    })
    .strict();

/** Where the next page of a task list starts: after this task, newest first. */
export interface A2aTaskListCursor {
    readonly startedAt: Date;
    readonly id: string;
}

/** The opaque page token for `cursor`. */
export function encodeTaskListCursor(cursor: A2aTaskListCursor): string {
    return Buffer.from(JSON.stringify({ s: cursor.startedAt.toISOString(), i: cursor.id }), 'utf8').toString(
        'base64url',
    );
}

/** A page token this build issued, or `null` for one it could not have. */
export function decodeTaskListCursor(token: string): A2aTaskListCursor | null {
    try {
        const parsed = JSON.parse(Buffer.from(token, 'base64url').toString('utf8')) as unknown;
        if (!parsed || typeof parsed !== 'object') return null;
        const { s, i } = parsed as { s?: unknown; i?: unknown };
        if (typeof s !== 'string' || typeof i !== 'string' || i.length === 0 || i.length > 128) return null;
        const startedAt = new Date(s);
        if (Number.isNaN(startedAt.getTime()) || startedAt.toISOString() !== s) return null;
        return { startedAt, id: i };
    } catch {
        return null;
    }
}

const EnvelopeSchema = z
    .object({
        jsonrpc: z.literal('2.0'),
        id: z.union([z.string().max(128), z.number().int()]),
        method: z.string().max(64),
        // JSON-RPC lets a request omit `params`; each method's own schema
        // then decides whether it needed them (`tasks/list` does not).
        params: z.unknown().optional(),
    })
    .strict();

export type A2aInboundRefusal =
    | 'NOT_JSON'
    | 'NOT_JSONRPC'
    | 'METHOD_REFUSED'
    | 'PARAMS_INVALID'
    | 'FILE_PART_REFUSED'
    | 'PART_KIND_REFUSED'
    | 'PUSH_NOTIFICATION_REFUSED'
    | 'TEXT_TOO_LARGE'
    | 'DATA_REFUSED'
    | 'WORKFLOW_NOT_NAMED';

/** A task to start: `message/send`, or the same answered as a stream (`message/stream`, #6123). */
interface A2aInboundTaskFields {
    readonly rpcId: string | number;
    /** A push configuration sent with the task (#6123), for the handler to accept or refuse. */
    readonly pushConfig: A2aPushConfig | null;
    readonly messageId: string;
    readonly contextId: string | null;
    readonly workflowKey: string;
    /** Every text part, joined with a blank line. Third-party content. */
    readonly text: string;
    /** Every data part, merged. Third-party content; values are short strings. */
    readonly data: Readonly<Record<string, string>>;
}

/** A task to read: `tasks/get`, or the same followed as a stream (`tasks/resubscribe`, #6123). */
interface A2aInboundTaskRefFields {
    readonly rpcId: string | number;
    readonly taskId: string;
}

/** Which task's push configuration to read or remove (#6123). */
interface A2aPushConfigRefFields {
    readonly rpcId: string | number;
    readonly taskId: string;
    /** `delete` always names one; `get` may; `list` never does. */
    readonly configId: string | null;
}

/**
 * One member per method, each with a single-literal `method`: TypeScript drops
 * a member from a union only where its discriminant is one literal, so a
 * shared `'message/send' | 'message/stream'` member would survive every
 * `!==` check and never narrow.
 */
export type A2aInboundRequest =
    | ({ readonly method: 'message/send' } & A2aInboundTaskFields)
    | ({ readonly method: 'message/stream' } & A2aInboundTaskFields)
    | ({ readonly method: 'tasks/get' } & A2aInboundTaskRefFields)
    | ({ readonly method: 'tasks/resubscribe' } & A2aInboundTaskRefFields)
    | {
          readonly method: 'tasks/pushNotificationConfig/set';
          readonly rpcId: string | number;
          readonly taskId: string;
          readonly pushConfig: A2aPushConfig;
      }
    | ({ readonly method: 'tasks/pushNotificationConfig/get' } & A2aPushConfigRefFields)
    | ({ readonly method: 'tasks/pushNotificationConfig/list' } & A2aPushConfigRefFields)
    | ({ readonly method: 'tasks/pushNotificationConfig/delete' } & A2aPushConfigRefFields & { readonly configId: string })
    /** #6124: the caller's own view of this workspace. Takes no parameters. */
    | { readonly method: 'agent/getAuthenticatedExtendedCard'; readonly rpcId: string | number }
    | {
          readonly method: 'tasks/list';
          readonly rpcId: string | number;
          /** A task's context is its id here, as `tasks/get` reports it. */
          readonly contextId: string | null;
          readonly state: A2aTaskState | null;
          readonly pageSize: number;
          readonly after: A2aTaskListCursor | null;
          readonly statusTimestampAfter: Date | null;
      };

export type A2aInboundParse =
    | { readonly ok: true; readonly request: A2aInboundRequest }
    | {
          readonly ok: false;
          readonly reason: A2aInboundRefusal;
          readonly rpcId: string | number | null;
          /**
           * The method name as RECEIVED, on `METHOD_REFUSED` only (#3866).
           *
           * Echoed so a caller can name the spec's own error for a v1.0
           * operation this build does not serve — `UnsupportedOperationError`
           * rather than a generic refusal — without parsing the body twice.
           */
          readonly method?: string;
      };

const INVALID: unique symbol = Symbol('invalid');

/**
 * A v1.0 caller's parameters as the v0.3 schemas read them (#6149), or
 * `INVALID`. Only `tenant` is removed, and only when it names this workspace;
 * every other member is translated or passed on for the strict schema to judge.
 */
function v1ParamsToV03(method: string, params: unknown, tenant: string): unknown {
    if (typeof params !== 'object' || params === null || Array.isArray(params)) return params;
    const out: Record<string, unknown> = { ...params };
    if ('tenant' in out) {
        if (out.tenant !== tenant) return INVALID;
        delete out.tenant;
    }
    if (method === 'message/send' || method === 'message/stream') {
        if ('message' in out) {
            const message = v1MessageToV03(out.message);
            if (message === null) return INVALID;
            out.message = message;
        }
        if ('configuration' in out) {
            const configuration = v1ConfigurationToV03(out.configuration);
            if (configuration === null) return INVALID;
            out.configuration = configuration;
        }
    }
    return out;
}

/**
 * Parse a peer's request. Called only after the peer is authenticated, its
 * signature verified and its card admitted: this is the first read of content.
 */
export function parseA2aInboundRequest(
    body: string,
    /**
     * v1.0 method names to rewrite to their v0.3 equivalents before the method
     * set is checked (#3866). Passed only for a v1.0 caller.
     *
     * An ALIAS applied here rather than a rewrite of the body, because the body
     * is evidence: `HostConsumerMessage` keeps the exact bytes received, and a
     * request whose stored bytes differ from what arrived is not evidence of
     * what arrived.
     */
    methodAliases: Readonly<Record<string, string>> = {},
    /**
     * Set for a caller that negotiated v1.0 (#6149): its parameters arrive in
     * v1.0's protobuf-JSON shapes and are read as the v0.3 ones before they are
     * validated (`v1-wire.ts`). `tenant` is the URL's: a request naming another
     * is refused, as the spec's `tenant` must match the interface's.
     */
    v1?: { readonly tenant: string },
): A2aInboundParse {
    let raw: unknown;
    try {
        raw = JSON.parse(body);
    } catch {
        return { ok: false, reason: 'NOT_JSON', rpcId: null };
    }
    const parsedEnv = EnvelopeSchema.safeParse(raw);
    if (!parsedEnv.success) return { ok: false, reason: 'NOT_JSONRPC', rpcId: null };
    const rpcId = parsedEnv.data.id;
    const method = methodAliases[parsedEnv.data.method] ?? parsedEnv.data.method;
    if (!A2A_INBOUND_METHODS.has(method as A2aMethod)) {
        return { ok: false, reason: 'METHOD_REFUSED', rpcId, method: parsedEnv.data.method };
    }
    let env = parsedEnv;
    if (v1) {
        const params = v1ParamsToV03(method, parsedEnv.data.params, v1.tenant);
        if (params === INVALID) return { ok: false, reason: 'PARAMS_INVALID', rpcId };
        env = { ...parsedEnv, data: { ...parsedEnv.data, params } };
    }

    if (method === 'agent/getAuthenticatedExtendedCard') {
        // The spec's request has no `params`; an empty object is tolerated,
        // anything in it is not.
        const params = env.data.params;
        if (params !== undefined && !(typeof params === 'object' && params !== null && Object.keys(params).length === 0)) {
            return { ok: false, reason: 'PARAMS_INVALID', rpcId };
        }
        return { ok: true, request: { method, rpcId } };
    }

    if (method === 'tasks/get' || method === 'tasks/resubscribe') {
        // `tasks/resubscribe` takes TaskIdParams, a subset of `tasks/get`'s.
        const p = GetParamsSchema.safeParse(env.data.params);
        if (!p.success) return { ok: false, reason: 'PARAMS_INVALID', rpcId };
        const taskId = p.data.id;
        return {
            ok: true,
            request:
                method === 'tasks/resubscribe'
                    ? { method: 'tasks/resubscribe', rpcId, taskId }
                    : { method: 'tasks/get', rpcId, taskId },
        };
    }

    if (method === 'tasks/pushNotificationConfig/set') {
        const p = SetPushParamsSchema.safeParse(env.data.params);
        if (!p.success) return { ok: false, reason: 'PARAMS_INVALID', rpcId };
        const pushConfig = pushConfigOf(p.data.pushNotificationConfig);
        if (!pushConfig) return { ok: false, reason: 'PUSH_NOTIFICATION_REFUSED', rpcId };
        return { ok: true, request: { method, rpcId, taskId: p.data.taskId, pushConfig } };
    }
    if (
        method === 'tasks/pushNotificationConfig/get'
        || method === 'tasks/pushNotificationConfig/list'
        || method === 'tasks/pushNotificationConfig/delete'
    ) {
        const p = PushConfigRefParamsSchema.safeParse(env.data.params);
        if (!p.success) return { ok: false, reason: 'PARAMS_INVALID', rpcId };
        const ref: A2aPushConfigRefFields = { rpcId, taskId: p.data.id, configId: p.data.pushNotificationConfigId ?? null };
        if (method === 'tasks/pushNotificationConfig/get') return { ok: true, request: { method, ...ref } };
        if (method === 'tasks/pushNotificationConfig/list') return { ok: true, request: { method, ...ref, configId: null } };
        // `delete` names the config it removes; the spec requires it.
        const configId = p.data.pushNotificationConfigId;
        if (configId === undefined) return { ok: false, reason: 'PARAMS_INVALID', rpcId };
        return { ok: true, request: { method, ...ref, configId } };
    }

    if (method === 'tasks/list') {
        const p = ListParamsSchema.safeParse(env.data.params ?? {});
        if (!p.success) return { ok: false, reason: 'PARAMS_INVALID', rpcId };
        const status = p.data.status;
        // Own keys only: `constructor` is not a task state.
        if (status !== undefined && !Object.hasOwn(TASK_STATE_FILTER, status)) {
            return { ok: false, reason: 'PARAMS_INVALID', rpcId };
        }
        const state = status === undefined ? null : TASK_STATE_FILTER[status];
        // An empty token is the first page, as the response's empty
        // `nextPageToken` means the last.
        const after = p.data.pageToken ? decodeTaskListCursor(p.data.pageToken) : null;
        if (p.data.pageToken && !after) return { ok: false, reason: 'PARAMS_INVALID', rpcId };
        return {
            ok: true,
            request: {
                method: 'tasks/list',
                rpcId,
                contextId: p.data.contextId ?? null,
                state,
                pageSize: p.data.pageSize ?? A2A_TASK_LIST_DEFAULT_PAGE,
                after,
                statusTimestampAfter: p.data.statusTimestampAfter ? new Date(p.data.statusTimestampAfter) : null,
            },
        };
    }

    const p = SendParamsSchema.safeParse(env.data.params);
    if (!p.success) return { ok: false, reason: 'PARAMS_INVALID', rpcId };
    let pushConfig: A2aPushConfig | null = null;
    if (p.data.configuration?.pushNotificationConfig !== undefined) {
        pushConfig = pushConfigOf(p.data.configuration.pushNotificationConfig);
        if (!pushConfig) return { ok: false, reason: 'PUSH_NOTIFICATION_REFUSED', rpcId };
    }

    const texts: string[] = [];
    const data: Record<string, string> = {};
    for (const part of p.data.message.parts) {
        if (part.kind === 'file') return { ok: false, reason: 'FILE_PART_REFUSED', rpcId };
        if (part.kind === 'text') {
            const t = TextPart.safeParse(part);
            if (!t.success) return { ok: false, reason: 'PARAMS_INVALID', rpcId };
            texts.push(t.data.text);
            continue;
        }
        if (part.kind === 'data') {
            const d = DataPart.safeParse(part);
            if (!d.success) return { ok: false, reason: 'PARAMS_INVALID', rpcId };
            for (const [k, v] of Object.entries(d.data.data)) {
                if (typeof v !== 'string' || v.length > A2A_MAX_DATA_VALUE_CHARS || k.length > 64) {
                    return { ok: false, reason: 'DATA_REFUSED', rpcId };
                }
                data[k] = v;
            }
            if (Object.keys(data).length > A2A_MAX_DATA_KEYS) return { ok: false, reason: 'DATA_REFUSED', rpcId };
            continue;
        }
        return { ok: false, reason: 'PART_KIND_REFUSED', rpcId };
    }
    const text = texts.join('\n\n');
    if (text.length > A2A_MAX_TEXT_CHARS) return { ok: false, reason: 'TEXT_TOO_LARGE', rpcId };

    const workflowKey = p.data.message.metadata?.workflowKey;
    if (typeof workflowKey !== 'string' || workflowKey.trim() === '' || workflowKey.length > 128) {
        return { ok: false, reason: 'WORKFLOW_NOT_NAMED', rpcId };
    }

    const task: A2aInboundTaskFields = {
        rpcId,
        pushConfig,
        messageId: p.data.message.messageId,
        contextId: p.data.message.contextId ?? null,
        workflowKey,
        text,
        data,
    };
    return {
        ok: true,
        request: method === 'message/stream' ? { method: 'message/stream', ...task } : { method: 'message/send', ...task },
    };
}

/** The A2A task states a run maps onto. */
export type A2aTaskState = 'submitted' | 'working' | 'input-required' | 'completed' | 'canceled' | 'failed' | 'rejected';

/**
 * A run's status as an A2A task state. A run waiting on a person in THIS
 * tenant is `working`, not `input-required`: the input it waits for is an
 * approval the peer cannot give.
 */
export function taskStateForRunStatus(status: string): A2aTaskState {
    switch (status) {
        case 'COMPLETED':
            return 'completed';
        case 'FAILED':
            return 'failed';
        case 'ABORTED':
            return 'canceled';
        case 'RUNNING':
        case 'AWAITING_APPROVAL':
        case 'PAUSED':
            return 'working';
        default:
            // An unknown status is not a success.
            return 'failed';
    }
}

/** A JSON-RPC success envelope. */
export function a2aResult(rpcId: string | number | null, result: unknown): string {
    return JSON.stringify({ jsonrpc: '2.0', id: rpcId, result });
}

/**
 * A JSON-RPC error. One generic message for every refusal (pinning rule 7,
 * I5 I): the reason goes to the audit row, never back to the peer.
 */
export function a2aRefusal(rpcId: string | number | null): string {
    return JSON.stringify({
        jsonrpc: '2.0',
        id: rpcId,
        error: {
            code: -32001,
            message:
                'Refused. If this peer or its agent card changed, it must be re-approved by the '
                + 'organisation that registered it.',
        },
    });
}

// ── Outbound ──────────────────────────────────────────────────────────────

export interface A2aOutboundSend {
    readonly rpcId: string;
    readonly messageId: string;
    readonly text: string;
    readonly contextId?: string | null;
    readonly taskId?: string | null;
    /** Which of the PEER's skills the task is for, when its card names several. */
    readonly skillId?: string | null;
}

/** The body of one `message/send` Inflect sends. Built here so the method set stays closed. */
export function buildA2aSendBody(send: A2aOutboundSend): string {
    const method: A2aMethod = 'message/send';
    if (!A2A_CLIENT_METHODS.has(method)) throw new Error('a2a client: message/send is not in the method set');
    const message: Record<string, unknown> = {
        kind: 'message',
        role: 'user',
        messageId: send.messageId,
        parts: [{ kind: 'text', text: send.text }],
    };
    if (send.contextId) message.contextId = send.contextId;
    if (send.taskId) message.taskId = send.taskId;
    // An Inflect receiver reads the workflow to run from `metadata.workflowKey`
    // (`parseA2aInboundRequest`), and an Inflect card's skill id IS the workflow
    // key (`host-card-skills.ts`). `skillId` alone left the two halves unable to
    // meet: every task one Inflect workspace sent another was refused
    // WORKFLOW_NOT_NAMED (#3752). Both names are sent, so a peer that reads
    // `skillId` is unaffected.
    if (send.skillId) message.metadata = { skillId: send.skillId, workflowKey: send.skillId };
    return JSON.stringify({
        jsonrpc: '2.0',
        id: send.rpcId,
        method,
        params: { message, configuration: { blocking: true } },
    });
}

/**
 * The body of one `tasks/get` Inflect sends (#3743): the peer's own task id and
 * nothing else. No history is asked for, because only the state is read.
 */
export function buildA2aTaskGetBody(get: { readonly rpcId: string; readonly taskId: string }): string {
    const method: A2aMethod = 'tasks/get';
    if (!A2A_CLIENT_METHODS.has(method)) throw new Error('a2a client: tasks/get is not in the method set');
    return JSON.stringify({ jsonrpc: '2.0', id: get.rpcId, method, params: { id: get.taskId } });
}

export type A2aPeerReply =
    | { readonly kind: 'task'; readonly taskId: string; readonly contextId: string | null; readonly state: string }
    | { readonly kind: 'message' }
    | { readonly kind: 'error'; readonly code: number }
    | { readonly kind: 'malformed' };

/**
 * Read a peer's answer to a send. Only the fields the journal settles on are
 * taken; the rest of the body is kept verbatim on the receipt row and never
 * interpreted here.
 */
export function parseA2aPeerReply(body: string, expectRpcId: string): A2aPeerReply {
    let raw: unknown;
    try {
        raw = JSON.parse(body);
    } catch {
        return { kind: 'malformed' };
    }
    if (!raw || typeof raw !== 'object') return { kind: 'malformed' };
    const r = raw as { jsonrpc?: unknown; id?: unknown; result?: unknown; error?: unknown };
    if (r.jsonrpc !== '2.0' || r.id !== expectRpcId) return { kind: 'malformed' };
    if (r.error && typeof r.error === 'object') {
        const code = (r.error as { code?: unknown }).code;
        return { kind: 'error', code: typeof code === 'number' ? code : 0 };
    }
    const result = r.result as { kind?: unknown; id?: unknown; contextId?: unknown; status?: { state?: unknown } } | undefined;
    if (!result || typeof result !== 'object') return { kind: 'malformed' };
    if (result.kind === 'message') return { kind: 'message' };
    if (result.kind === 'task' && typeof result.id === 'string' && typeof result.status?.state === 'string') {
        return {
            kind: 'task',
            taskId: result.id.slice(0, 128),
            contextId: typeof result.contextId === 'string' ? result.contextId.slice(0, 128) : null,
            state: result.status.state.slice(0, 32),
        };
    }
    return { kind: 'malformed' };
}
