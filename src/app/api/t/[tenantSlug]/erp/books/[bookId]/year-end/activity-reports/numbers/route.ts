import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { recordErpActivityNumber } from '@/app-layer/usecases/erp/year-end/activity-reports';
import { ErpActivityNumberBody } from '@/app-layer/schemas/erp/year-end.schemas';

type Params = { tenantSlug: string; bookId: string };

/** Record the number of a report filed without a worksheet (P35). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.filings_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const result = await recordErpActivityNumber(ctx, bookId, ErpActivityNumberBody.parse(await req.json()));
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
