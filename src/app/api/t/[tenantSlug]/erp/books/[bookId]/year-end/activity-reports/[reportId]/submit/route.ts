import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { submitErpActivityReport } from '@/app-layer/usecases/erp/year-end/activity-reports';
import { ErpYearEndVersionBody } from '@/app-layer/schemas/erp/year-end.schemas';

type Params = { tenantSlug: string; bookId: string; reportId: string };

/** Send a worksheet for approval (P35). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId, reportId } = await params;
        return jsonResponse(await submitErpActivityReport(ctx, bookId, reportId, ErpYearEndVersionBody.parse(await req.json())));
    }),
);
