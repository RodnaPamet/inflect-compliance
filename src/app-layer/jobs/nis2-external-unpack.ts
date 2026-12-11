/**
 * nis2-external-unpack — open one ZIP uploaded into an external NIS2
 * assessment and take each document in it into the assessment (#6294). The
 * work is `services/nis2-external-unpack.ts`; this wraps it in the job
 * runner's request context and span.
 */
import { runJob } from '@/lib/observability/job-runner';
import type { Nis2ExternalUnpackPayload } from './types';
import {
    unpackNis2ExternalArchive,
    type Nis2ExternalUnpackDeps,
    type Nis2ExternalUnpackResult,
} from '@/app-layer/services/nis2-external-unpack';

export async function runNis2ExternalUnpackJob(
    payload: Nis2ExternalUnpackPayload,
    deps: Nis2ExternalUnpackDeps = {},
): Promise<Nis2ExternalUnpackResult> {
    return runJob(
        'nis2-external-unpack',
        () =>
            unpackNis2ExternalArchive(
                { tenantId: payload.tenantId, archiveId: payload.archiveId, requestId: payload.requestId },
                deps,
            ),
        { tenantId: payload.tenantId },
    );
}
