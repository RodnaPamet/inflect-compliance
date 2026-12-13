import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { summarizeCrmPipeline } from '@/app-layer/usecases/crm/deals';
import { CrmPipelineReportQuery } from '@/app-layer/schemas/crm/deal.schemas';

/**
 * Count and sum per stage and per currency for one pipeline, read from the
 * same deals the list shows for the same filters. Answers the time it is for
 * (`asOf`), the latest change among the deals counted (`watermark`) and the
 * filters applied, which the deal list takes unchanged as the drill-down.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.view', async (req: NextRequest, _routeArgs, ctx) => {
        const { asOf, ...filters } = CrmPipelineReportQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await summarizeCrmPipeline(ctx, { ...filters, asOf: asOf ? new Date(asOf) : null }));
    }),
);
