/**
 * RUN ONE QUEUED IMPORT of a client's file with the worker's own job body, for
 * an end-to-end spec (Infleqt Audit 6b).
 *
 *     node --import tsx tests/e2e/run-queued-dataset-import.ts <tenantId> <datasetId> [add-up]
 *
 * The harness runs no BullMQ worker (see `run-queued-agent-run.ts`), so the start
 * leaves its import waiting. The body asks everything again and decides alone.
 * With `add-up` its items are added up after it, and the outcome is that one's.
 */
import 'dotenv/config';

import { runAuditDatasetImportJob } from '../../src/app-layer/jobs/audit-dataset-import';
import { runAuditDatasetSummariseJob } from '../../src/app-layer/jobs/audit-dataset-summarise';
import { DATASET_SUMMARY_TIMEOUT_MS } from '../../src/lib/audit-datasets/limits';
import { quietUntil } from '../../src/lib/audit-datasets/quiet-hours';

/** The process's own log lines share its stdout. */
const OUTCOME_PREFIX = 'RUN_OUTCOME ';

/**
 * Nothing is imported in the quiet hours (6c), and a spec runs at any hour: then
 * this process's clock says they are over. Ten minutes before them counts too,
 * because adding up begins only when it can end before they do.
 */
function pastTheQuietHours(): void {
    const Clock = Date;
    const ahead = (quietUntil(new Clock(), DATASET_SUMMARY_TIMEOUT_MS)?.getTime() ?? Clock.now()) - Clock.now();
    if (ahead === 0) return;
    globalThis.Date = new Proxy(Clock, {
        construct: (target, args: [number]) => (args.length ? new target(...args) : new target(target.now() + ahead)),
        get: (target, key) => (key === 'now' ? () => target.now() + ahead : Reflect.get(target, key)),
    });
}

async function main(): Promise<void> {
    const [tenantId, datasetId, addUp] = process.argv.slice(2);
    if (!tenantId || !datasetId) {
        process.stderr.write('usage: run-queued-dataset-import.ts <tenantId> <datasetId> [add-up]\n');
        process.exit(2);
    }
    pastTheQuietHours();
    const imported = await runAuditDatasetImportJob({ tenantId, datasetId });
    const outcome = addUp === 'add-up' && imported.status === 'COMPLETE' ? await runAuditDatasetSummariseJob({ tenantId, datasetId }) : imported;
    process.stdout.write(`${OUTCOME_PREFIX}${JSON.stringify(outcome)}\n`);
    process.exit(0);
}

main().catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
    process.exit(1);
});
