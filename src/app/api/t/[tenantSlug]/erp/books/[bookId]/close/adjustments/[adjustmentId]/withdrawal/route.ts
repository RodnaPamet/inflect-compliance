import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { withdrawErpCloseAdjustment } from '@/app-layer/usecases/erp/close/adjustments';
import { ErpCloseVersionBody } from '@/app-layer/schemas/erp/close.schemas';

type Params = { tenantSlug: string; bookId: string; adjustmentId: string };

/** Withdraw one's own proposed closing entry (P18.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId, adjustmentId } = await params;
        const input = ErpCloseVersionBody.parse(await req.json());
        return jsonResponse(await withdrawErpCloseAdjustment(ctx, bookId, adjustmentId, input));
    }),
);
