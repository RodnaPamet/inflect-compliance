import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { refreshErpCutoverChecklist } from '@/app-layer/usecases/erp/cutover/checklist';

type Params = { tenantSlug: string; cutoverId: string };

/** Read the checklist again (Inflect Business P27). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.accounting_manage', async (_req: NextRequest, { params }, ctx) => {
        const { cutoverId } = await params;
        return jsonResponse(await refreshErpCutoverChecklist(ctx, cutoverId));
    }),
);
