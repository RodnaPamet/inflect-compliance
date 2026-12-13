import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listCrmPipelines } from '@/app-layer/usecases/crm/pipelines';

/** The workspace's pipelines, the default first, each with its stages in board order. */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.view', async (_req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse({ items: await listCrmPipelines(ctx) });
    }),
);
