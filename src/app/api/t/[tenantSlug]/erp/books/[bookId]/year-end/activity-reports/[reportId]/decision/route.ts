import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { decideErpActivityReport } from '@/app-layer/usecases/erp/year-end/activity-reports';
import { ErpActivityDecisionBody } from '@/app-layer/schemas/erp/year-end.schemas';

type Params = { tenantSlug: string; bookId: string; reportId: string };

/** Approve a worksheet or send it back (P35). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { bookId, reportId } = await params;
        return jsonResponse(await decideErpActivityReport(ctx, bookId, reportId, ErpActivityDecisionBody.parse(await req.json())));
    }),
);
