import { NextRequest } from 'next/server';
import { getTenantCtx } from '@/app-layer/context';
import { listNis2GapAssessmentHistory } from '@/app-layer/usecases/nis2-gap-lifecycle';
import { computeNis2Readiness, listNis2ReadinessSnapshots } from '@/app-layer/usecases/nis2-readiness';
import { listNis2ExternalHistory } from '@/app-layer/usecases/nis2-external-review';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

/** GET — the NIS2 gap-assessment lifecycle surface: run history, readiness
 *  trend snapshots, and the latest run's scored readiness (+ prioritised gaps).
 *  `external` is each external (client) assessment's latest evaluation, scored
 *  (#6289): listed in the history table, never in the trend or the score. */
export const GET = withApiErrorHandling(async (
    req: NextRequest,
    { params: paramsPromise }: { params: Promise<{ tenantSlug: string }> },
) => {
    const params = await paramsPromise;
    const ctx = await getTenantCtx(params, req);
    const [history, snapshots, latest, external] = await Promise.all([
        listNis2GapAssessmentHistory(ctx),
        listNis2ReadinessSnapshots(ctx),
        computeNis2Readiness(ctx),
        listNis2ExternalHistory(ctx),
    ]);
    return jsonResponse({ history, snapshots, latest, external });
});
