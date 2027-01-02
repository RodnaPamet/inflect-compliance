import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpActivityReport } from '@/app-layer/usecases/erp/year-end/activity-reports';

type Params = { tenantSlug: string; bookId: string; reportId: string };

/** One report: its figures by code, its findings and its number (P35). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req, { params }, ctx) => {
        const { bookId, reportId } = await params;
        return jsonResponse(await getErpActivityReport(ctx, bookId, reportId));
    }),
);
