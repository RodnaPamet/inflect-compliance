/**
 * audit-dataset-import: import one client file into an audit
 * (`services/audit-dataset-run.ts`). Safe to run again after any stop.
 *
 * @module jobs/audit-dataset-import
 */
import { runJob } from '@/lib/observability/job-runner';
import { runDatasetImport, type DatasetRunOutcome } from '../services/audit-dataset-run';

export function runAuditDatasetImportJob(payload: { tenantId: string; datasetId: string }): Promise<DatasetRunOutcome> {
    return runJob('audit-dataset-import', () => runDatasetImport(payload), { tenantId: payload.tenantId });
}
