import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { dismissErpReorderProposal } from '@/app-layer/usecases/erp/reorder-proposals';
import { ErpReorderProposalDismissBody } from '@/app-layer/schemas/erp/reorder.schemas';

type Params = { tenantSlug: string; proposalId: string };

/** Dismiss a reorder proposal, with a reason from the list (P25.1c). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_inventory.purchasing', async (req: NextRequest, { params }, ctx) => {
        const { proposalId } = await params;
        const body = ErpReorderProposalDismissBody.parse(await req.json());
        return jsonResponse(await dismissErpReorderProposal(ctx, proposalId, body));
    }),
);
