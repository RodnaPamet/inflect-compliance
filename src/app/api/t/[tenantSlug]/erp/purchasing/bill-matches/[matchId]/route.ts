import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpBillMatchForDesk } from '@/app-layer/usecases/erp/purchasing-screens';

type Params = { tenantSlug: string; matchId: string };

/** One bill match with its lines and the figures it was judged on (P25.3b), and what the reader may do with it (P25.3d1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_inventory.view', async (_req: NextRequest, { params }, ctx) => {
        const { matchId } = await params;
        return jsonResponse(await getErpBillMatchForDesk(ctx, matchId));
    }),
);
