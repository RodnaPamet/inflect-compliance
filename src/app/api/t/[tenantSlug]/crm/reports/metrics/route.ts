import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getCrmSalesMetrics } from '@/app-layer/usecases/crm/sales-metrics';
import { CrmSalesMetricsQuery } from '@/app-layer/schemas/crm/sales-metrics.schemas';

/**
 * The six figures of CRM's sales metric dictionary (P11.1) for one period and
 * set of filters, each computed from the records the caller may see. A figure
 * with nothing under it reads NOT_ASSESSED, never zero; outstanding invoices
 * read UNAVAILABLE while any issued invoice has no fresh balance reading.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.view', async (req: NextRequest, _routeArgs, ctx) => {
        const query = CrmSalesMetricsQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await getCrmSalesMetrics(ctx, query));
    }),
);
