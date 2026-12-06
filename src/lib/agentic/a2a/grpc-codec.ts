/**
 * THE A2A gRPC CONTRACT, LOADED FROM THE VENDORED PROTO (#6124).
 *
 * The listener speaks the normative `lf.a2a.v1` proto (`vendor/a2a-proto`,
 * byte-identical to the spec at tag v1.0.1). Each call is decoded from protobuf
 * into canonical proto3 JSON (protobufjs's `protojson`: `Struct` as an object,
 * `Timestamp` as RFC 3339, enums by name), which is exactly the v1.0 JSON the
 * JSON-RPC and REST doors already carry, and each answer is encoded back.
 *
 * Encoding is STRICT: an answer member the proto does not define is an error,
 * not a silently dropped field. The v1.0 wire shapes (`v1-wire.ts`) are held
 * to the same proto by `tests/unit/a2a-v1-wire.test.ts`, so a strict refusal
 * here means a shape drifted, and the call fails INTERNAL rather than
 * answering something other than what the core decided.
 *
 * The disk read is lazy and cached: importing this module reads nothing.
 */
import * as path from 'node:path';

import protobuf from 'protobufjs';
import protojson from 'protobufjs/ext/protojson.js';
import descriptor from 'protobufjs/ext/descriptor.js';

import { A2A_ERROR_DOMAIN, type A2aRefusalStatus } from './rest-binding';
import { A2A_GRPC_SERVICE } from './grpc-binding';

/** Where the vendored contract lives; the runtime image copies it (Dockerfile). */
export const A2A_GRPC_PROTO_DIR = 'vendor/a2a-proto/v1.0.1';

/** One RPC of the service, with its codec. */
export interface A2aGrpcMethod {
    /** The RPC name, which is also the v1.0 JSON-RPC method name. */
    readonly name: string;
    /** `/lf.a2a.v1.A2AService/<name>`. */
    readonly path: string;
    readonly responseStream: boolean;
    /** The request's bytes as proto3 JSON; throws on bytes that do not decode. */
    decodeRequest(bytes: Uint8Array): unknown;
    /** A response in proto3 JSON as bytes; throws on a member the proto does not define. */
    encodeResponse(json: unknown): Buffer;
    /** The client's half, for tests and tooling: a request as bytes. */
    encodeRequest(json: unknown): Buffer;
    /** The client's half: a response's bytes as proto3 JSON. */
    decodeResponse(bytes: Uint8Array): unknown;
}

/**
 * `google.rpc.Status` and `google.rpc.ErrorInfo`, the two messages a refusal
 * carries in `grpc-status-details-bin` (§10.6). Written out rather than
 * vendored: two messages, four fields, unchanged since googleapis published
 * them; `tests/unit/a2a-grpc-binding.test.ts` reads them back.
 */
const RPC_STATUS_JSON = {
    nested: {
        google: {
            nested: {
                rpc: {
                    nested: {
                        Status: {
                            fields: {
                                code: { type: 'int32', id: 1 },
                                message: { type: 'string', id: 2 },
                                details: { rule: 'repeated', type: 'google.protobuf.Any', id: 3 },
                            },
                        },
                        ErrorInfo: {
                            fields: {
                                reason: { type: 'string', id: 1 },
                                domain: { type: 'string', id: 2 },
                                metadata: { keyType: 'string', type: 'string', id: 3 },
                            },
                        },
                    },
                },
            },
        },
    },
};

interface Contract {
    readonly methods: readonly A2aGrpcMethod[];
    readonly status: protobuf.Type;
}

let cached: Contract | undefined;

function load(): Contract {
    if (cached) return cached;
    // `client.proto` extends `google.protobuf.MethodOptions`; protobufjs
    // ships the descriptor (as its `ext/descriptor` namespace) but does not
    // register it by file name. Taken from there rather than by importing its
    // JSON: the listener's bundle leaves node_modules external, and Node will
    // not import a bare `.json` specifier as an ES module.
    protobuf.common('google/protobuf/descriptor.proto', {
        nested: { google: { nested: { protobuf: (descriptor as unknown as protobuf.Namespace).toJSON() } } },
    });
    const root = new protobuf.Root();
    /*
        The directory is written as a LITERAL, not as `A2A_GRPC_PROTO_DIR`:
        `catalogue-reaches-production` follows `process.cwd()` reads only in
        that form, to prove the runtime image copies what they resolve to (the
        same rule `openshell/grpc-transport.ts` states). A test holds the two
        spellings equal.
    */
    const dir = path.resolve(process.cwd(), 'vendor/a2a-proto/v1.0.1');
    root.resolvePath = (_origin: string, target: string) => path.join(dir, target);
    // `google/protobuf/any.proto` is bundled by protobufjs; the contract does
    // not import it, but `google.rpc.Status.details` is `repeated Any`.
    root.loadSync(['a2a.proto', 'google/protobuf/any.proto'], { keepCase: false });
    root.addJSON(RPC_STATUS_JSON.nested);
    root.resolveAll();

    const service = root.lookupService(A2A_GRPC_SERVICE);
    const methods = service.methodsArray.map((m): A2aGrpcMethod => {
        const request = m.resolvedRequestType as protobuf.Type;
        const response = m.resolvedResponseType as protobuf.Type;
        return {
            name: m.name,
            path: `/${A2A_GRPC_SERVICE}/${m.name}`,
            responseStream: m.responseStream === true,
            decodeRequest: (bytes) => protojson.toJson(request, request.decode(bytes)),
            encodeResponse: (json) => Buffer.from(response.encode(protojson.fromJson(response, json)).finish()),
            encodeRequest: (json) => Buffer.from(request.encode(protojson.fromJson(request, json)).finish()),
            decodeResponse: (bytes) => protojson.toJson(response, response.decode(bytes)),
        };
    });
    cached = { methods, status: root.lookupType('google.rpc.Status') };
    return cached;
}

/** Every RPC of the service, in the proto's order. */
export function a2aGrpcMethods(): readonly A2aGrpcMethod[] {
    return load().methods;
}

/**
 * The `grpc-status-details-bin` value for a refusal: a `google.rpc.Status`
 * whose details carry an `ErrorInfo` when the refusal is one of the spec's
 * errors (§10.6), and nothing else otherwise.
 */
export function grpcStatusDetails(code: number, status: A2aRefusalStatus): Buffer {
    const type = load().status;
    const details = status.reason === null
        ? []
        : [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: status.reason, domain: A2A_ERROR_DOMAIN }];
    return Buffer.from(type.encode(protojson.fromJson(type, { code, message: status.message, details })).finish());
}

/** Reads a `grpc-status-details-bin` value back, for tests and clients. */
export function decodeGrpcStatusDetails(bytes: Uint8Array): unknown {
    const type = load().status;
    return protojson.toJson(type, type.decode(bytes));
}
