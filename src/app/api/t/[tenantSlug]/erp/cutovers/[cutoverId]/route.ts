import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpCutover } from '@/app-layer/usecases/erp/cutover/views';

type Params = { tenantSlug: string; cutoverId: string };

/** One move to ERP: its checklist, frozen figures, signatures and areas (Inflect Business P27). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { cutoverId } = await params;
        return jsonResponse(await getErpCutover(ctx, cutoverId));
    }),
);
