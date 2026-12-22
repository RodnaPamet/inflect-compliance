import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpBillsWaitingForOrder } from '@/app-layer/usecases/erp/purchasing-screens';

/** The bills that do not post because their supplier has an open order (Inflect Business P25.3f). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.view', async (_req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listErpBillsWaitingForOrder(ctx));
    }),
);
