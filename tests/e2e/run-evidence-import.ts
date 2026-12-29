/**
 * RUN ONE EVIDENCE ZIP IMPORT with the worker's own job body, for an end-to-end
 * spec: the harness runs no worker (see `finish-stored-upload.ts`).
 *
 *     node --import tsx tests/e2e/run-evidence-import.ts <tenantId> <importId>
 */
import 'dotenv/config';

import { runEvidenceImport } from '../../src/app-layer/jobs/evidence-import';

async function main(): Promise<void> {
    const [tenantId, importId] = process.argv.slice(2);
    if (!tenantId || !importId) {
        process.stderr.write('usage: run-evidence-import.ts <tenantId> <importId>\n');
        process.exit(2);
    }
    const { outcome, imported, leftOut } = await runEvidenceImport({ tenantId, importId });
    process.stdout.write(`IMPORT_OUTCOME ${outcome} ${imported} ${leftOut}\n`);
    process.exit(0);
}

main().catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
    process.exit(1);
});
