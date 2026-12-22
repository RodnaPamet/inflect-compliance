import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { decideErpCloseImport } from '@/app-layer/usecases/erp/close/imports';
import { ErpCloseDecisionBody } from '@/app-layer/schemas/erp/close.schemas';

type Params = { tenantSlug: string; bookId: string; importId: string };

/** Approve or reject imported balances (P18.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { bookId, importId } = await params;
        const input = ErpCloseDecisionBody.parse(await req.json());
        return jsonResponse(await decideErpCloseImport(ctx, bookId, importId, input));
    }),
);
