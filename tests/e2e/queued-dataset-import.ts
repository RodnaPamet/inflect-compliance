/** Runs a queued import of a client's file in a process of its own, because the harness has no worker. */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** How the import ended. With `addUp`, its items are added up as well, as the worker does after it. */
export async function runQueuedImport(tenantId: string, datasetId: string, { addUp = false } = {}): Promise<string> {
    const { stdout } = await run(process.execPath, ['--import', 'tsx', 'tests/e2e/run-queued-dataset-import.ts', tenantId, datasetId, ...(addUp ? ['add-up'] : [])], {
        timeout: 180_000,
        maxBuffer: 32 * 1024 * 1024,
        env: {
            ...process.env,
            NODE_ENV: 'test',
            SKIP_ENV_VALIDATION: '1',
            // The key the web tier sealed the request's texts with.
            DATA_ENCRYPTION_KEY: process.env.DATA_ENCRYPTION_KEY ?? 'e2e-deterministic-test-encryption-key-32+-chars',
        },
    });
    const line = stdout.split('\n').find((l) => l.startsWith('RUN_OUTCOME ')) ?? 'RUN_OUTCOME {}';
    return (JSON.parse(line.slice('RUN_OUTCOME '.length)) as { status?: string }).status ?? '';
}
