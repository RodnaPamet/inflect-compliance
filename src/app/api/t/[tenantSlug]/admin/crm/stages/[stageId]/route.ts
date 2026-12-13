import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { CrmStageRenameBody } from '@/app-layer/schemas/crm/pipeline-settings.schemas';
import { renameCrmStage } from '@/app-layer/usecases/crm/pipelines';

/** A sales manager renames a stage, open or an outcome (P04.2b). */
export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, stageId: string }>('crm.team_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmStageRenameBody);
        return jsonResponse(await renameCrmStage(ctx, params.stageId, body));
    }),
);
