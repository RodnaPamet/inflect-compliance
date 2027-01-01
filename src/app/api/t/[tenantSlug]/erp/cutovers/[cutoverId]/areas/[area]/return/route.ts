import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpCutoverAreaParam, ErpCutoverAreaReturnBody } from '@/app-layer/schemas/erp/cutover.schemas';
import { returnErpArea } from '@/app-layer/usecases/erp/cutover/activation';

type Params = { tenantSlug: string; cutoverId: string; area: string };

/** Give one area back to the former system: the workspace owner (Inflect Business P27). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { cutoverId, area } = await params;
        const input = ErpCutoverAreaReturnBody.parse(await req.json());
        return jsonResponse(await returnErpArea(ctx, cutoverId, { ...input, area: ErpCutoverAreaParam.parse(area) }));
    }),
);
