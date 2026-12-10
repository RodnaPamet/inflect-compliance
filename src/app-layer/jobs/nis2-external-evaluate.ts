/**
 * nis2-external-evaluate — evaluate an external NIS2 assessment's evidence
 * against the gap questions (#6288). The work is
 * `services/nis2-external-evaluate.ts`; this wraps it in the job runner's
 * request context and span.
 */
import { runJob } from '@/lib/observability/job-runner';
import type { Nis2ExternalEvaluatePayload } from './types';
import {
    runNis2ExternalEvaluation,
    type EvaluationDeps,
    type EvaluationRunResult,
} from '@/app-layer/services/nis2-external-evaluate';

export async function runNis2ExternalEvaluateJob(
    payload: Nis2ExternalEvaluatePayload,
    deps: EvaluationDeps = {},
): Promise<EvaluationRunResult> {
    return runJob(
        'nis2-external-evaluate',
        () => runNis2ExternalEvaluation({ tenantId: payload.tenantId, runId: payload.runId }, deps),
        { tenantId: payload.tenantId },
    );
}
