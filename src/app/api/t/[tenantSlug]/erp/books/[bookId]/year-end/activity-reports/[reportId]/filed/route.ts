import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { recordErpActivityReportFiled } from '@/app-layer/usecases/erp/year-end/activity-reports';
import { ErpActivityFiledBody } from '@/app-layer/schemas/erp/year-end.schemas';

type Params = { tenantSlug: string; bookId: string; reportId: string };

/** Record the number the statistics institute gave (P35). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.filings_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId, reportId } = await params;
        return jsonResponse(await recordErpActivityReportFiled(ctx, bookId, reportId, ErpActivityFiledBody.parse(await req.json())));
    }),
);
