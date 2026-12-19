import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { exporterLocale } from '@/lib/pdf/wording';
import { exportCrmSalesMetricRecords } from '@/app-layer/usecases/crm/sales-metrics';
import { CrmSalesMetricsQuery } from '@/app-layer/schemas/crm/sales-metrics.schemas';

/**
 * Every record under one figure of the sales report as CSV, the drill-down's
 * own rows for the same filters. Cells are neutralised against spreadsheet
 * formulas. 409 `CRM_METRIC_EXPORT_TOO_LARGE` past 10,000 records.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, metricId: string }>('crm.view', async (req: NextRequest, { params }, ctx) => {
        const query = CrmSalesMetricsQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        const { filename, csv } = await exportCrmSalesMetricRecords(ctx, params.metricId, query, { locale: exporterLocale(req) });
        return new NextResponse(csv, {
            status: 200,
            headers: {
                'Content-Type': 'text/csv; charset=utf-8',
                'Content-Disposition': contentDispositionHeader(filename),
            },
        });
    }),
);
