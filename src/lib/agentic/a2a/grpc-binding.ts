/**
 * THE gRPC BINDING, AS A TRANSLATION (#6124, owner decisions 2026-12-06).
 *
 * A2A v1.0 §10 defines a gRPC binding: the `lf.a2a.v1.A2AService` of the
 * normative proto, with `google.rpc.Status` errors and service parameters in
 * metadata. It is a third DOOR, and it holds nothing of its own, as the REST
 * one does not (`rest-binding.ts`): a call becomes the v1.0 JSON-RPC request
 * it means, `handleInboundA2a` decides everything, and its answer is
 * translated back.
 *
 * **Host consumers only, v1.0 only** (owner decision 2026-12-06): the core
 * refuses any other credential and any other version for `binding: 'GRPC'`.
 * A pinned peer's receipt covers an exact JSON-RPC body, which a protobuf call
 * does not have.
 *
 * **The tenant is the request's `tenant` field.** The listener serves every
 * workspace on one service path, so the workspace comes from the message the
 * proto gives every request for it, which the v1.0 card's GRPC interface
 * names. A call without one is refused before the core is asked.
 *
 * Pure: no I/O. The proto codec is `grpc-codec.ts`; the listener is
 * `grpc-server.ts`.
 */
import { randomUUID } from 'node:crypto';

import { a2aRefusalStatus, type A2aRefusalStatus } from './rest-binding';

/** The service's full name in the vendored proto. */
export const A2A_GRPC_SERVICE = 'lf.a2a.v1.A2AService';

/**
 * The fixed JSON-RPC id of a `SendMessage` / `SendStreamingMessage` call, for
 * the reason the REST binding fixes its own (`A2A_REST_SEND_RPC_ID`): the same
 * message under the same token is still a REPLAY. Every other call gets a
 * fresh id, because asking about a task again is how a client polls.
 */
export const A2A_GRPC_SEND_RPC_ID = 'a2a-grpc';

/**
 * The listener's port when `A2A_GRPC_PORT` is unset. Here, in the module that
 * imports nothing of the core, so the container healthcheck can read it
 * without loading the app.
 */
export const A2A_GRPC_DEFAULT_PORT = 50051;

const SENDS = new Set(['SendMessage', 'SendStreamingMessage']);

/** gRPC status codes by canonical name (grpc/doc/statuscodes.md). */
export const GRPC_CODE: Readonly<Record<string, number>> = {
    OK: 0,
    CANCELLED: 1,
    UNKNOWN: 2,
    INVALID_ARGUMENT: 3,
    DEADLINE_EXCEEDED: 4,
    NOT_FOUND: 5,
    ALREADY_EXISTS: 6,
    PERMISSION_DENIED: 7,
    RESOURCE_EXHAUSTED: 8,
    FAILED_PRECONDITION: 9,
    ABORTED: 10,
    OUT_OF_RANGE: 11,
    UNIMPLEMENTED: 12,
    INTERNAL: 13,
    UNAVAILABLE: 14,
    DATA_LOSS: 15,
    UNAUTHENTICATED: 16,
};

/** A gRPC call, as the JSON-RPC request it means, or the refusal it gets first. */
export type A2aGrpcRoute =
    | { readonly ok: true; readonly tenantSlug: string; readonly body: string }
    | { readonly ok: false; readonly refused: A2aGrpcRefusal };

/** A refusal as gRPC sends it: the code, and the `google.rpc.Status` it carries. */
export interface A2aGrpcRefusal {
    readonly code: number;
    readonly status: A2aRefusalStatus;
}

/** The refusal for an HTTP-shaped status and the core's outcome label. */
export function grpcRefusal(http: number, outcome: string | null): A2aGrpcRefusal {
    const status = a2aRefusalStatus(http, outcome);
    return { code: GRPC_CODE[status.status] ?? GRPC_CODE.UNKNOWN, status };
}

const TENANT_SHAPE = /^[a-z0-9][a-z0-9-]{0,62}$/;

/**
 * The JSON-RPC request a gRPC call means. `request` is the call's message as
 * protobuf JSON (`grpc-codec.ts` decodes it); it is placed into `params` as it
 * is, `tenant` included, which the core's v1.0 parser holds to the workspace
 * and strips.
 */
export function grpcToJsonRpc(method: string, request: unknown): A2aGrpcRoute {
    const message = request !== null && typeof request === 'object' && !Array.isArray(request) ? (request as Record<string, unknown>) : null;
    const tenant = message?.tenant;
    if (typeof tenant !== 'string' || !TENANT_SHAPE.test(tenant)) {
        return { ok: false, refused: grpcRefusal(400, null) };
    }
    const id = SENDS.has(method) ? A2A_GRPC_SEND_RPC_ID : `a2a-grpc-${randomUUID()}`;
    return {
        ok: true,
        tenantSlug: tenant,
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params: message }),
    };
}
