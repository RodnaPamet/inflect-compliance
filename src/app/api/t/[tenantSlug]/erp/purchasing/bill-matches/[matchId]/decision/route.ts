import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { decideErpBillMatch } from '@/app-layer/usecases/erp/bill-matches';
import { ErpBillMatchDecisionBody } from '@/app-layer/schemas/erp/bill-match.schemas';

type Params = { tenantSlug: string; matchId: string };

/** Accept a held match as a second person, or dispute one (P25.3b). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_inventory.approve', async (req: NextRequest, { params }, ctx) => {
        const { matchId } = await params;
        return jsonResponse(await decideErpBillMatch(ctx, matchId, ErpBillMatchDecisionBody.parse(await req.json())));
    }),
);
