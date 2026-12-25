import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpBillsToMatch } from '@/app-layer/usecases/erp/purchasing-screens';

/**
 * The approved, unposted supplier bills a buyer can match to a purchase order
 * (Inflect Business P25.3d1): number, supplier, days and net amount only. The
 * bills' own list stays an accountant's.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.purchasing', async (_req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listErpBillsToMatch(ctx));
    }),
);
