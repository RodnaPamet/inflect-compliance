import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpCutoverAreaParam, ErpCutoverVersionBody } from '@/app-layer/schemas/erp/cutover.schemas';
import { activateErpArea } from '@/app-layer/usecases/erp/cutover/activation';

type Params = { tenantSlug: string; cutoverId: string; area: string };

/** Start one area in ERP: the workspace owner, asked again by the usecase (Inflect Business P27). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { cutoverId, area } = await params;
        const input = ErpCutoverVersionBody.parse(await req.json());
        return jsonResponse(await activateErpArea(ctx, cutoverId, { ...input, area: ErpCutoverAreaParam.parse(area) }));
    }),
);
