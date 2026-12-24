import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpCutoverAbandonBody } from '@/app-layer/schemas/erp/cutover.schemas';
import { abandonErpCutover } from '@/app-layer/usecases/erp/cutover/cutovers';

type Params = { tenantSlug: string; cutoverId: string };

/** Give a move up before any area started (Inflect Business P27). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { cutoverId } = await params;
        const input = ErpCutoverAbandonBody.parse(await req.json());
        return jsonResponse(await abandonErpCutover(ctx, cutoverId, input));
    }),
);
