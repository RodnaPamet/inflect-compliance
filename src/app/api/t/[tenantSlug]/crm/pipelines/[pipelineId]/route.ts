import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getCrmPipeline } from '@/app-layer/usecases/crm/pipelines';

/** One pipeline with its live stages in board order and its retired stages. */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, pipelineId: string }>('crm.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCrmPipeline(ctx, params.pipelineId));
    }),
);
