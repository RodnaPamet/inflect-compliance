import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { orderErpReorderProposal } from '@/app-layer/usecases/erp/reorder-proposals';
import { ErpReorderProposalOrderBody } from '@/app-layer/schemas/erp/reorder.schemas';

type Params = { tenantSlug: string; proposalId: string };

/**
 * Turn a reorder proposal into one draft purchase order, which then needs its
 * approval (P25.1c). Ordering it again answers with the same order (200).
 */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_inventory.purchasing', async (req: NextRequest, { params }, ctx) => {
        const { proposalId } = await params;
        const body = ErpReorderProposalOrderBody.parse(await req.json());
        const result = await orderErpReorderProposal(ctx, proposalId, body);
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
