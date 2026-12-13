import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { CrmStageOrderBody } from '@/app-layer/schemas/crm/pipeline-settings.schemas';
import { reorderCrmStages } from '@/app-layer/usecases/crm/pipelines';

/**
 * A sales manager puts the pipeline's open stages in a new order (P04.2b).
 * The body names every live open stage once; Won and Lost keep their places.
 */
export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, pipelineId: string }>('crm.team_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmStageOrderBody);
        return jsonResponse(await reorderCrmStages(ctx, params.pipelineId, body));
    }),
);
