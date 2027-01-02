import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { prepareErpActivityReport } from '@/app-layer/usecases/erp/year-end/activity-reports';
import { ErpActivityReportBody } from '@/app-layer/schemas/erp/year-end.schemas';

type Params = { tenantSlug: string; bookId: string };

/** Prepare the activity report's worksheet from the approved statements (P35). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const result = await prepareErpActivityReport(ctx, bookId, ErpActivityReportBody.parse(await req.json()));
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
