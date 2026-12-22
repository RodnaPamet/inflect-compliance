import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listErpReorderProposals, requestErpReorderProposals } from '@/app-layer/usecases/erp/reorder-proposals';
import { ErpReorderProposalListQuery, ErpReorderProposalRequestBody } from '@/app-layer/schemas/erp/reorder.schemas';

/**
 * The workspace's reorder proposals, newest first, and asking one warehouse
 * what it is running low on (P25.1c). Asking again writes nothing new and
 * answers with the open proposals (200).
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.view', async (req: NextRequest, _routeArgs, ctx) => {
        const { limit, ...query } = ErpReorderProposalListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listErpReorderProposals(ctx, { ...query, pageSize: limit }));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('erp_inventory.purchasing', async (req: NextRequest, _routeArgs, ctx) => {
        const body = ErpReorderProposalRequestBody.parse(await req.json());
        const result = await requestErpReorderProposals(ctx, body);
        return jsonResponse(result, { status: result.created > 0 ? 201 : 200 });
    }),
);
