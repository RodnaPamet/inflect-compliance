/**
 * stored-upload-finish: turn one received upload into its record
 * (`services/stored-upload-finish.ts`). Safe to run again after any step.
 *
 * @module jobs/stored-upload-finish
 */
import { runJob } from '@/lib/observability/job-runner';
import { finishStoredUpload, type FinishUploadResult } from '../services/stored-upload-finish';

export function runStoredUploadFinishJob(payload: { tenantId: string; uploadId: string }): Promise<FinishUploadResult> {
    return runJob('stored-upload-finish', () => finishStoredUpload(payload), { tenantId: payload.tenantId });
}
