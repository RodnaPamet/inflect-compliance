/**
 * Container healthcheck for the `a2a-grpc` service (#6124).
 *
 * Exits 0 when the listener answers a real gRPC call over HTTP/2 the way it
 * should, 1 otherwise. The call is a `GetTask` that names no tenant: the
 * listener decodes it with the vendored contract and refuses it
 * INVALID_ARGUMENT before the inbound core is asked, so a pass proves the
 * socket, the HTTP/2 framing, the codec and the handler, and touches no
 * database, no tenant and no audit row. A process-existence or TCP check would
 * report a listener whose contract failed to load as healthy.
 *
 * Bundled to `dist/a2a-grpc-healthcheck.mjs` (build-worker.mjs) because the
 * runner image carries no source tree.
 *
 * @module scripts/a2a-grpc-healthcheck
 */
import * as grpc from '@grpc/grpc-js';

import { A2A_GRPC_DEFAULT_PORT, GRPC_CODE } from '../src/lib/agentic/a2a/grpc-binding';
import { a2aGrpcMethods } from '../src/lib/agentic/a2a/grpc-codec';

const DEADLINE_MS = 5_000;

function main(): Promise<number> {
    const port = process.env.A2A_GRPC_PORT ? Number(process.env.A2A_GRPC_PORT) : A2A_GRPC_DEFAULT_PORT;
    const getTask = a2aGrpcMethods().find((m) => m.name === 'GetTask');
    if (!getTask) {
        process.stderr.write('a2a-grpc-healthcheck: the contract has no GetTask\n');
        return Promise.resolve(1);
    }
    const client = new grpc.Client(`127.0.0.1:${port}`, grpc.credentials.createInsecure());
    return new Promise<number>((resolve) => {
        client.makeUnaryRequest(
            getTask.path,
            (b: Buffer) => b,
            (b: Buffer) => b,
            getTask.encodeRequest({}),
            new grpc.Metadata(),
            { deadline: Date.now() + DEADLINE_MS },
            (err) => {
                client.close();
                if (err?.code === GRPC_CODE.INVALID_ARGUMENT) return resolve(0);
                process.stderr.write(
                    `a2a-grpc-healthcheck: expected INVALID_ARGUMENT, got ${err ? `code ${err.code}` : 'an answer'}\n`,
                );
                resolve(1);
            },
        );
    });
}

main().then(
    (code) => process.exit(code),
    (err: unknown) => {
        process.stderr.write(`a2a-grpc-healthcheck: ${err instanceof Error ? err.message : String(err)}\n`);
        process.exit(1);
    },
);
