/**
 * Approve what an agent proposed about a work item, on the item's page (Islestone
 * module 6.3e): the change is made as the person. Open to the item's assignee and to whoever may
 * open the review queue, which the usecase asks; the queue then asks all it
 * asks on its own page.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { decideDelegateProposal } from '@/app-layer/usecases/pm/delegate';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string; proposalId: string }>('pm_work_items.view', async (_req: NextRequest, { params }, ctx) =>
        jsonResponse(await decideDelegateProposal(ctx, params.workItemId, params.proposalId, 'approve')),
    ),
);
