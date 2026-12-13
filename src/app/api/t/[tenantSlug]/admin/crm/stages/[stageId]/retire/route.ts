import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { CrmStageRetireBody } from '@/app-layer/schemas/crm/pipeline-settings.schemas';
import { retireCrmStage } from '@/app-layer/usecases/crm/pipelines';

/**
 * A sales manager retires an open stage (P04.2b). A stage that still holds
 * deals is retired only with an open stage to move them to, each move a
 * recorded MIGRATED change, in the one transaction; a retired stage is never
 * deleted, so its history stays readable.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, stageId: string }>('crm.team_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmStageRetireBody);
        return jsonResponse(await retireCrmStage(ctx, params.stageId, body));
    }),
);
