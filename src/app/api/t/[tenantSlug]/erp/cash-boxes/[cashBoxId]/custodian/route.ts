import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpCashBoxCustodianBody } from '@/app-layer/schemas/erp/cash.schemas';
import { changeErpCashBoxCustodian } from '@/app-layer/usecases/erp/cash-boxes';

type Params = { tenantSlug: string; cashBoxId: string };

/** Hand a cash box to another custodian. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { cashBoxId } = await params;
        return jsonResponse(await changeErpCashBoxCustodian(ctx, cashBoxId, ErpCashBoxCustodianBody.parse(await req.json())));
    }),
);
