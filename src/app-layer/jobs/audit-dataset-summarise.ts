/**
 * audit-dataset-summarise: add up one imported dataset by item and by month
 * (`services/audit-dataset-summary.ts`). Safe to run again after any stop.
 *
 * @module jobs/audit-dataset-summarise
 */
import { runJob } from '@/lib/observability/job-runner';
import { summariseDataset, type SummaryOutcome } from '../services/audit-dataset-summary';

export function runAuditDatasetSummariseJob(payload: { tenantId: string; datasetId: string }): Promise<SummaryOutcome> {
    return runJob('audit-dataset-summarise', () => summariseDataset(payload), { tenantId: payload.tenantId });
}
