/**
 * RUN ONE QUEUED IMPORT of a client's file with the worker's own job body, for
 * an end-to-end spec (Infleqt Audit 6b).
 *
 *     node --import tsx tests/e2e/run-queued-dataset-import.ts <tenantId> <datasetId>
 *
 * The harness runs no BullMQ worker (see `run-queued-agent-run.ts`), so the start
 * leaves its import waiting. The body asks everything again and decides alone.
 */
import 'dotenv/config';

import { runAuditDatasetImportJob } from '../../src/app-layer/jobs/audit-dataset-import';

/** The process's own log lines share its stdout. */
const OUTCOME_PREFIX = 'RUN_OUTCOME ';

async function main(): Promise<void> {
    const [tenantId, datasetId] = process.argv.slice(2);
    if (!tenantId || !datasetId) {
        process.stderr.write('usage: run-queued-dataset-import.ts <tenantId> <datasetId>\n');
        process.exit(2);
    }
    const outcome = await runAuditDatasetImportJob({ tenantId, datasetId });
    process.stdout.write(`${OUTCOME_PREFIX}${JSON.stringify(outcome)}\n`);
    process.exit(0);
}

main().catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
    process.exit(1);
});
