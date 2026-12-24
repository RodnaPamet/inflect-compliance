import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { proposeErpBillMatch } from '@/app-layer/usecases/erp/bill-matches';
import { listErpBillMatchesNamed } from '@/app-layer/usecases/erp/purchasing-screens';
import { ErpBillMatchListQuery, ErpBillMatchProposeBody } from '@/app-layer/schemas/erp/bill-match.schemas';

/**
 * The matches of supplier bills to purchase orders, newest first, and a new
 * one (Inflect Business P25.3b). The same command id again answers with the
 * match it wrote (200).
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.view', async (req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listErpBillMatchesNamed(ctx, ErpBillMatchListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.purchasing', async (req: NextRequest, _routeArgs, ctx) => {
        const body = ErpBillMatchProposeBody.parse(await req.json());
        const answer = await proposeErpBillMatch(ctx, body);
        return jsonResponse(answer, { status: answer.replayed ? 200 : 201 });
    }),
);
