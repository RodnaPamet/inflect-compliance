/**
 * Make a remediation task in this workspace for one confirmed gap of an
 * external NIS2 assessment (#6290; opt-in, owner decision 2026-12-11).
 * `admin.manage`; the usecase asks the Admin tier again, then refuses an
 * unconfirmed verdict and a question that is not a gap. Idempotent.
 */
import { NextRequest } from 'next/server';
import { createNis2ExternalGapTask } from '@/app-layer/usecases/nis2-external-export';
import { requirePermission } from '@/lib/security/permission-middleware';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; assessmentId: string; questionId: string }>(
        'admin.manage',
        async (_req: NextRequest, { params }, ctx) => {
            const result = await createNis2ExternalGapTask(ctx, params.assessmentId, params.questionId);
            return jsonResponse(result, { status: result.created ? 201 : 200 });
        },
    ),
);
