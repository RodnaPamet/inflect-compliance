import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { CrmPipelineCreateBody } from '@/app-layer/schemas/crm/pipeline-settings.schemas';
import { createCrmPipeline } from '@/app-layer/usecases/crm/pipelines';

/**
 * CRM's section of the admin console (P04.2b, U24): a sales manager adds a
 * pipeline, which starts with the default stages. Reading pipelines is the
 * seller API's (`crm/pipelines`).
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.team_manage', async (req: NextRequest, _route, ctx) => {
        const body = await parseJsonBody(req, CrmPipelineCreateBody);
        return jsonResponse(await createCrmPipeline(ctx, body), { status: 201 });
    }),
);
