import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { keepErpActivityReport } from '@/app-layer/usecases/erp/year-end/activity-reports';
import { ErpActivityKeepBody } from '@/app-layer/schemas/erp/year-end.schemas';

type Params = { tenantSlug: string; bookId: string; reportId: string };

/** Say that a filed report stands although the statements moved (P35). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { bookId, reportId } = await params;
        return jsonResponse(await keepErpActivityReport(ctx, bookId, reportId, ErpActivityKeepBody.parse(await req.json())));
    }),
);
