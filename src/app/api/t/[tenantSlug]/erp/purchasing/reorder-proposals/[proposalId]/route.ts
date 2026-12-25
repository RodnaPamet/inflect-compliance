import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getErpReorderProposal } from '@/app-layer/usecases/erp/reorder-proposals';

type Params = { tenantSlug: string; proposalId: string };

/** One reorder proposal, with the figures as they read now while it is open (P25.1c). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_inventory.view', async (_req: NextRequest, { params }, ctx) => {
        const { proposalId } = await params;
        return jsonResponse(await getErpReorderProposal(ctx, proposalId));
    }),
);
