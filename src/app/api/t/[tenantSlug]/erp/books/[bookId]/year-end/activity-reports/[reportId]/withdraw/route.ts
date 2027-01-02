import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { withdrawErpActivityReport } from '@/app-layer/usecases/erp/year-end/activity-reports';
import { ErpActivityWithdrawBody } from '@/app-layer/schemas/erp/year-end.schemas';

type Params = { tenantSlug: string; bookId: string; reportId: string };

/** Take a worksheet back, or a number recorded in error. The usecase asks the filing key for a number (P35). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId, reportId } = await params;
        return jsonResponse(await withdrawErpActivityReport(ctx, bookId, reportId, ErpActivityWithdrawBody.parse(await req.json())));
    }),
);
