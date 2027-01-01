/**
 * A process that works on one dataset until it is done, as the worker does: the
 * job's own function, asked again when it says to wait or when a run broke.
 * `dataset-worker.ts` builds it with the hour, the disk and the queue stated.
 *
 *   node <built file> <workspace> <dataset>
 */
import { runDatasetImport } from '@/app-layer/services/audit-dataset-run';
import { summariseDataset } from '@/app-layer/services/audit-dataset-summary';

const [tenantId, datasetId] = process.argv.slice(2) as [string, string];
const say = (what: string) => process.stdout.write(`${what}\n`);

async function untilDone(what: string, run: (asked: { tenantId: string; datasetId: string }) => Promise<{ status: string }>) {
    for (;;) {
        const { status } = await run({ tenantId, datasetId }).catch((err: Error) => ({ status: `BROKE ${err.message}` }));
        say(`${what} ${status}`);
        if (status !== 'WAITING' && !status.startsWith('BROKE')) return status;
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
}

async function main() {
    say('AT WORK');
    await untilDone('import', runDatasetImport);
    await untilDone('summary', summariseDataset);
}

void main().then(() => {
    say('DONE');
    process.exit(0);
});
