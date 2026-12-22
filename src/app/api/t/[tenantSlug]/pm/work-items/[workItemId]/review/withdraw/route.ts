/**
 * Withdraw a work item's open review round; the next one is planned with the
 * same steps. `If-Match` names the round's version, optional. (Islestone
 * module A13a; Islestone's route of the same path, same licensor.)
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { withdrawWorkItemReview } from '@/app-layer/usecases/pm/work-item-review';
import { expectedVersionFrom } from '@/lib/pm/if-match';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.edit', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(await withdrawWorkItemReview(ctx, params.workItemId, expectedVersionFrom(req)));
    }),
);
