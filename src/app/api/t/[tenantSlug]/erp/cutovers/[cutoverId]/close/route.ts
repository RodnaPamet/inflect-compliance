import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpCutoverVersionBody } from '@/app-layer/schemas/erp/cutover.schemas';
import { closeErpCutover } from '@/app-layer/usecases/erp/cutover/cutovers';

type Params = { tenantSlug: string; cutoverId: string };

/** Finish a move once its first month is closed (Inflect Business P27). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_approve', async (req: NextRequest, { params }, ctx) => {
        const { cutoverId } = await params;
        const input = ErpCutoverVersionBody.parse(await req.json());
        return jsonResponse(await closeErpCutover(ctx, cutoverId, input));
    }),
);
