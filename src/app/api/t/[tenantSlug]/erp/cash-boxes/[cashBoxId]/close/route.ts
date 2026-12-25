import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpCashBoxCloseBody } from '@/app-layer/schemas/erp/cash.schemas';
import { closeErpCashBox } from '@/app-layer/usecases/erp/cash-boxes';

type Params = { tenantSlug: string; cashBoxId: string };

/** Close an empty cash box with nothing waiting. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (req: NextRequest, { params }, ctx) => {
        const { cashBoxId } = await params;
        return jsonResponse(await closeErpCashBox(ctx, cashBoxId, ErpCashBoxCloseBody.parse(await req.json())));
    }),
);
