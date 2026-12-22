import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { decideErpCloseAdjustment } from '@/app-layer/usecases/erp/close/adjustments';
import { ErpCloseDecisionBody } from '@/app-layer/schemas/erp/close.schemas';

type Params = { tenantSlug: string; bookId: string; adjustmentId: string };

/** Approve and post a closing entry, or send it back (P18.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { bookId, adjustmentId } = await params;
        const input = ErpCloseDecisionBody.parse(await req.json());
        return jsonResponse(await decideErpCloseAdjustment(ctx, bookId, adjustmentId, input));
    }),
);
