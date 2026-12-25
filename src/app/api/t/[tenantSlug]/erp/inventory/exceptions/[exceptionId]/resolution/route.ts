import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { resolveStockException } from '@/app-layer/usecases/erp/stock-exceptions';
import { ErpStockExceptionResolutionBody } from '@/app-layer/schemas/erp/stock-transfer.schemas';

/** Say where missing units turned out to be; a write-off also takes `erp_inventory.approve`, asked in the usecase (P25.2b). */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; exceptionId: string }>('erp_inventory.warehouse', async (req: NextRequest, { params }, ctx) => {
        const { exceptionId } = await params;
        const body = ErpStockExceptionResolutionBody.parse(await req.json());
        const answer = await resolveStockException(ctx, exceptionId, body);
        return jsonResponse(answer, { status: answer.replayed ? 200 : 201 });
    }),
);
