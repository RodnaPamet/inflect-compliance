import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { postDueErpCloseReversals } from '@/app-layer/usecases/erp/close/adjustments';
import { ErpCloseReversalsBody } from '@/app-layer/schemas/erp/close.schemas';

type Params = { tenantSlug: string; bookId: string };

/** Post the reversals and releases due in an open month (P18.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const input = ErpCloseReversalsBody.parse(await req.json());
        return jsonResponse(await postDueErpCloseReversals(ctx, bookId, input));
    }),
);
