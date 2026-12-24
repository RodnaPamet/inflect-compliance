import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { reviewErpDrill } from '@/app-layer/usecases/erp/cutover/drills';
import { ErpDrillReviewBody } from '@/app-layer/schemas/erp/parallel.schemas';

type Params = { tenantSlug: string; drillId: string };

/** Confirm or refuse an exercise somebody else recorded, once (P27.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { drillId } = await params;
        return jsonResponse(await reviewErpDrill(ctx, drillId, ErpDrillReviewBody.parse(await req.json())));
    }),
);
