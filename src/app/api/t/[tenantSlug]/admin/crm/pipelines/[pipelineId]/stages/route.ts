import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { CrmStageAddBody } from '@/app-layer/schemas/crm/pipeline-settings.schemas';
import { addCrmStage } from '@/app-layer/usecases/crm/pipelines';

/** A sales manager adds an open stage, at the end or at a position (P04.2b). */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, pipelineId: string }>('crm.team_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmStageAddBody);
        return jsonResponse(await addCrmStage(ctx, params.pipelineId, body), { status: 201 });
    }),
);
