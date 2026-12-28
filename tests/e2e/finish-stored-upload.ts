/**
 * FINISH ONE UPLOAD SENT IN PIECES with the worker's own job body, for an
 * end-to-end spec.
 *
 *     node --import tsx tests/e2e/finish-stored-upload.ts <tenantId> <uploadId>
 *
 * The E2E harness runs no worker (see `run-queued-agent-run.ts`), so the web
 * tier seals the upload, queues its job and leaves it there. A spec that must
 * see the file recorded runs exactly that job here, in a process of its own.
 * The outcome line starts `UPLOAD_OUTCOME `, because log lines share stdout.
 */
import 'dotenv/config';

import { runStoredUploadFinishJob } from '../../src/app-layer/jobs/stored-upload-finish';

async function main(): Promise<void> {
    const [tenantId, uploadId] = process.argv.slice(2);
    if (!tenantId || !uploadId) {
        process.stderr.write('usage: finish-stored-upload.ts <tenantId> <uploadId>\n');
        process.exit(2);
    }
    const { outcome } = await runStoredUploadFinishJob({ tenantId, uploadId });
    process.stdout.write(`UPLOAD_OUTCOME ${outcome}\n`);
    process.exit(0);
}

main().catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
    process.exit(1);
});
