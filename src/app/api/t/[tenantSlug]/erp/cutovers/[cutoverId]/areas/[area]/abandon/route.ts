import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpCutoverAreaParam, ErpCutoverAbandonBody } from '@/app-layer/schemas/erp/cutover.schemas';
import { abandonErpCutoverArea } from '@/app-layer/usecases/erp/cutover/cutovers';

type Params = { tenantSlug: string; cutoverId: string; area: string };

/** Leave one waiting area out of the move (Inflect Business P27). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { cutoverId, area } = await params;
        const input = ErpCutoverAbandonBody.parse(await req.json());
        return jsonResponse(await abandonErpCutoverArea(ctx, cutoverId, { ...input, area: ErpCutoverAreaParam.parse(area) }));
    }),
);
