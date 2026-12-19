import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listCrmSalesMetricRecords } from '@/app-layer/usecases/crm/sales-metrics';
import { CrmSalesMetricRecordsQuery } from '@/app-layer/schemas/crm/sales-metrics.schemas';

/**
 * The records under one figure of the sales report, a page at a time, read
 * with the figure's own where clause and the same filters, so the rows add up
 * to the headline. 404 `CRM_METRIC_NOT_FOUND` for a metric the dictionary
 * does not name.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, metricId: string }>('crm.view', async (req: NextRequest, { params }, ctx) => {
        const query = CrmSalesMetricRecordsQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listCrmSalesMetricRecords(ctx, params.metricId, query));
    }),
);
