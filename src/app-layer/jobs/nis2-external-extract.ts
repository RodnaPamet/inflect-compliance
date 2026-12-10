/**
 * nis2-external-extract — read one file uploaded into an external NIS2
 * assessment into text chunks (#6287). The work is
 * `services/nis2-external-extract.ts`; this wraps it in the job runner's
 * request context and span.
 */
import { runJob } from '@/lib/observability/job-runner';
import type { Nis2ExternalExtractPayload } from './types';
import type { FileChunkDeps } from '@/app-layer/services/knowledge-file-chunks';
import {
    extractNis2ExternalFile,
    type Nis2ExternalExtractResult,
} from '@/app-layer/services/nis2-external-extract';

export async function runNis2ExternalExtractJob(
    payload: Nis2ExternalExtractPayload,
    deps: FileChunkDeps = {},
): Promise<Nis2ExternalExtractResult> {
    return runJob(
        'nis2-external-extract',
        () => extractNis2ExternalFile({ tenantId: payload.tenantId, fileId: payload.fileId }, deps),
        { tenantId: payload.tenantId },
    );
}
