import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { signErpCloseItem } from '@/app-layer/usecases/erp/close/runs';
import { ErpCloseVersionBody } from '@/app-layer/schemas/erp/close.schemas';

type Params = { tenantSlug: string; bookId: string; runId: string; itemCode: string };

/** Sign one checklist line as its source stands now (P18.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (req: NextRequest, { params }, ctx) => {
        const { bookId, runId, itemCode } = await params;
        const input = ErpCloseVersionBody.parse(await req.json());
        return jsonResponse(await signErpCloseItem(ctx, bookId, runId, itemCode, input));
    }),
);
