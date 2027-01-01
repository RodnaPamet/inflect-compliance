import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { ErpCutoverSignBody } from '@/app-layer/schemas/erp/cutover.schemas';
import { signErpCutover } from '@/app-layer/usecases/erp/cutover/signatures';

type Params = { tenantSlug: string; cutoverId: string };

/** Sign the frozen figures; the usecase asks what each part needs (Inflect Business P27). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { cutoverId } = await params;
        const input = ErpCutoverSignBody.parse(await req.json());
        return jsonResponse(await signErpCutover(ctx, cutoverId, input));
    }),
);
