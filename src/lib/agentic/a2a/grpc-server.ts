/**
 * THE A2A gRPC LISTENER (#6124, owner decisions 2026-12-06).
 *
 * `lf.a2a.v1.A2AService` over plaintext HTTP/2, for the `a2a-grpc` container:
 * Caddy terminates TLS at the public origin and proxies
 * `/lf.a2a.v1.A2AService/*` to it over h2c. `scripts/a2a-grpc.ts` boots it.
 *
 * Every method is ONE path, `serve`, and it holds no decision of its own:
 *
 *   bytes ─decode─► proto3 JSON ─grpcToJsonRpc─► v1.0 JSON-RPC request
 *         ─handleInboundA2a(binding: 'GRPC')─► the core's answer
 *         ─encode─► the response message, or a stream of them, or a status
 *
 * The core decides who may call (a host consumer's token, refused for any
 * other credential on this binding), which version (1.0 only), the quota, the
 * replay check, the egress guard and the answer. A request the core is never
 * asked about is refused for its SHAPE only: bytes that do not decode, a
 * missing or malformed `tenant`, or a body over the A2A cap. Before any of it
 * comes the per-address limit the HTTP doors get from `withApiErrorHandling`,
 * which this process never passes through: over it, RESOURCE_EXHAUSTED, with
 * nothing decoded, looked up or recorded.
 *
 * Messages are bounded by the same caps as the HTTP doors: 64 KiB in, 256 KiB
 * out, enforced by grpc-js before a handler runs.
 */
import { isIP } from 'node:net';

import * as grpc from '@grpc/grpc-js';

import { handleInboundA2a } from '@/app-layer/usecases/a2a-inbound';
import { logger } from '@/lib/observability/logger';
import { requestIdOrNew } from '@/lib/observability/request-id';
// Not from `rate-limit-middleware`, which re-exports all four: it imports
// `next/server`, and Node, which runs this listener directly, cannot load that.
import { API_MUTATION_LIMIT, checkRateLimit } from '@/lib/security/rate-limit';
import { buildRateLimitKey, isRateLimitBypassed } from '@/lib/security/rate-limit-key';

import { grpcRefusal, grpcToJsonRpc, type A2aGrpcRefusal } from './grpc-binding';

export { A2A_GRPC_DEFAULT_PORT } from './grpc-binding';
import { a2aGrpcMethods, grpcStatusDetails, type A2aGrpcMethod } from './grpc-codec';
import { A2A_MAX_BODY_BYTES, A2A_MAX_RESPONSE_BYTES } from './protocol';
import { a2aResultOf, a2aStreamResults } from './rest-binding';
import { A2A_VERSION_HEADER } from './version';


/** A single-valued metadata entry, or `null` when it is absent or repeated. */
function metadataValue(metadata: grpc.Metadata, key: string): string | null {
    const values = metadata.get(key);
    return values.length === 1 && typeof values[0] === 'string' ? values[0] : null;
}

/** A refusal as grpc-js sends it, with its `google.rpc.Status` in the trailers. */
function statusError(refused: A2aGrpcRefusal): Partial<grpc.StatusObject> {
    const metadata = new grpc.Metadata();
    metadata.set('grpc-status-details-bin', grpcStatusDetails(refused.code, refused.status));
    return { code: refused.code, details: refused.status.message, metadata };
}

/** The limiter's scope: this door has its own budget, as each scope does. */
const A2A_GRPC_RATE_LIMIT_SCOPE = 'a2a-grpc';

/**
 * The address a call is counted against. Caddy SETS `x-real-ip` to the address
 * that connected to it, replacing whatever the caller sent, and it is the only
 * way in from outside the compose network. `x-forwarded-for` is not read: a
 * list is something a caller can add to. A call with no such header (the
 * healthcheck, in-network) is counted against its own socket's address.
 */
function callerAddress(metadata: grpc.Metadata, peer: string): string {
    const real = metadataValue(metadata, 'x-real-ip')?.trim();
    if (real && isIP(real)) return real;
    return peer.replace(/:\d+$/, '');
}

/** True when this call is over its address's budget. Charged once per call. */
function overAddressLimit(metadata: grpc.Metadata, peer: string): boolean {
    if (isRateLimitBypassed()) return false;
    const key = buildRateLimitKey(A2A_GRPC_RATE_LIMIT_SCOPE, callerAddress(metadata, peer));
    const result = checkRateLimit(key, API_MUTATION_LIMIT);
    if (result.allowed) return false;
    // No address in the line: it is personal data (#5306).
    logger.warn('rate-limit.blocked', {
        component: 'a2a-grpc',
        scope: 'a2a-grpc',
        retryAfterMs: result.retryAfterMs,
    });
    return true;
}

type Decided =
    | { readonly refused: A2aGrpcRefusal }
    | { readonly answer: Awaited<ReturnType<typeof handleInboundA2a>> };

/** The one path every method takes: count, decode, translate, and ask the core. */
async function serve(
    method: A2aGrpcMethod,
    call: { readonly request: Buffer; readonly metadata: grpc.Metadata; getPeer(): string },
    signal: AbortSignal,
): Promise<Decided> {
    const { request: bytes, metadata } = call;
    if (overAddressLimit(metadata, call.getPeer())) return { refused: grpcRefusal(429, null) };
    let request: unknown;
    try {
        request = method.decodeRequest(bytes);
    } catch {
        return { refused: grpcRefusal(400, null) };
    }
    const route = grpcToJsonRpc(method.name, request);
    if (!route.ok) return { refused: route.refused };
    if (Buffer.byteLength(route.body, 'utf8') > A2A_MAX_BODY_BYTES) return { refused: grpcRefusal(413, null) };
    const answer = await handleInboundA2a({
        tenantSlug: route.tenantSlug,
        authorization: metadataValue(metadata, 'authorization'),
        receiptHeader: null,
        // This interface is v1.0's: absent metadata means 1.0 here, as at the
        // REST interface; the core refuses any other version on this binding.
        protocolVersion: metadataValue(metadata, A2A_VERSION_HEADER) ?? '1.0',
        body: route.body,
        requestId: requestIdOrNew(metadataValue(metadata, 'x-request-id')),
        signal,
        binding: 'GRPC',
    });
    return { answer };
}

/** An answer that is not one result: the core's refusal, or a malformed 200. */
function refusalOf(answer: { readonly status: number; readonly outcome: string }): A2aGrpcRefusal {
    return grpcRefusal(answer.status === 200 ? 500 : answer.status, answer.outcome);
}

function unaryHandler(method: A2aGrpcMethod): grpc.handleUnaryCall<Buffer, Buffer> {
    return (call, callback) => {
        const aborted = new AbortController();
        call.on('cancelled', () => aborted.abort());
        serve(method, call, aborted.signal)
            .then((decided) => {
                if ('refused' in decided) return callback(statusError(decided.refused));
                const { answer } = decided;
                if (answer.stream) {
                    // A unary method never streams; the core decided something
                    // this door cannot send, so nothing is sent.
                    void answer.stream.cancel().catch(() => undefined);
                    return callback(statusError(grpcRefusal(500, null)));
                }
                const result = a2aResultOf(answer);
                if (result === undefined) return callback(statusError(refusalOf(answer)));
                let encoded: Buffer;
                try {
                    encoded = method.encodeResponse(result);
                } catch (err) {
                    logger.error('a2a grpc answer did not encode', {
                        component: 'a2a-grpc',
                        method: method.name,
                        error: err instanceof Error ? err.message : String(err),
                    });
                    return callback(statusError(grpcRefusal(500, null)));
                }
                return callback(null, encoded);
            })
            .catch((err: unknown) => {
                logger.error('a2a grpc call failed', {
                    component: 'a2a-grpc',
                    method: method.name,
                    error: err instanceof Error ? err.message : String(err),
                });
                callback(statusError(grpcRefusal(500, null)));
            });
    };
}

function streamHandler(method: A2aGrpcMethod): grpc.handleServerStreamingCall<Buffer, Buffer> {
    return (call) => {
        const aborted = new AbortController();
        call.on('cancelled', () => aborted.abort());
        const fail = (refused: A2aGrpcRefusal) => {
            call.emit('error', statusError(refused));
        };
        serve(method, call, aborted.signal)
            .then(async (decided) => {
                if ('refused' in decided) return fail(decided.refused);
                const { answer } = decided;
                if (!answer.stream) {
                    // A refusal, or (for a request the core answers whole) a
                    // single result, which is one event of the stream.
                    const result = a2aResultOf(answer);
                    if (result === undefined) return fail(refusalOf(answer));
                    call.write(method.encodeResponse(result));
                    return call.end();
                }
                for await (const result of a2aStreamResults(answer.stream)) {
                    if (aborted.signal.aborted) return;
                    // A keep-alive carries nothing; HTTP/2 keeps the stream open.
                    if (result === null) continue;
                    call.write(method.encodeResponse(result));
                }
                if (!aborted.signal.aborted) call.end();
            })
            .catch((err: unknown) => {
                logger.error('a2a grpc stream failed', {
                    component: 'a2a-grpc',
                    method: method.name,
                    error: err instanceof Error ? err.message : String(err),
                });
                if (!aborted.signal.aborted) fail(grpcRefusal(500, null));
            });
    };
}

const passThrough = (b: Buffer): Buffer => b;

/** A server with the service added and nothing bound: the caller binds it. */
export function createA2aGrpcServer(): grpc.Server {
    const server = new grpc.Server({
        'grpc.max_receive_message_length': A2A_MAX_BODY_BYTES,
        'grpc.max_send_message_length': A2A_MAX_RESPONSE_BYTES,
        // Ping an idle stream so the proxy does not close a long subscription.
        'grpc.keepalive_time_ms': 30_000,
        'grpc.keepalive_timeout_ms': 10_000,
    });
    const definition: Record<string, grpc.MethodDefinition<Buffer, Buffer>> = {};
    const implementation: grpc.UntypedServiceImplementation = {};
    for (const method of a2aGrpcMethods()) {
        definition[method.name] = {
            path: method.path,
            requestStream: false,
            responseStream: method.responseStream,
            // Bytes both ways: the handler decodes and encodes, so a request
            // that does not decode is refused INVALID_ARGUMENT by `serve`,
            // and an answer that does not encode is logged.
            requestSerialize: passThrough,
            requestDeserialize: passThrough,
            responseSerialize: passThrough,
            responseDeserialize: passThrough,
            originalName: method.name,
        };
        implementation[method.name] = method.responseStream ? streamHandler(method) : unaryHandler(method);
    }
    server.addService(definition, implementation);
    return server;
}

/** Binds `server` on all interfaces at `port`; plaintext, the proxy holds TLS. */
export function bindA2aGrpcServer(server: grpc.Server, port: number): Promise<number> {
    return new Promise((resolve, reject) => {
        server.bindAsync(`0.0.0.0:${port}`, grpc.ServerCredentials.createInsecure(), (err, bound) => {
            if (err) reject(err);
            else resolve(bound);
        });
    });
}
