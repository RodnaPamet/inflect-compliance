import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { markErpBankDuplicate } from '@/app-layer/usecases/erp/bank-statements';
import { ErpBankDuplicateBody } from '@/app-layer/schemas/erp/bank.schemas';

type Params = { tenantSlug: string; movementId: string };

/** Say a bank transaction repeats another of its account, or take that back (P20.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.bank_view', async (req: NextRequest, { params }, ctx) => {
        const { movementId } = await params;
        return jsonResponse(await markErpBankDuplicate(ctx, movementId, ErpBankDuplicateBody.parse(await req.json())));
    }),
);
