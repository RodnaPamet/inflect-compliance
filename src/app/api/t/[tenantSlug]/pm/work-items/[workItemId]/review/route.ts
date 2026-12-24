/**
 * A work item's review: its rounds, newest first, their steps and responses,
 * and what the caller may do (Islestone module A13a; Islestone's route of the
 * same path, same licensor). Not Platform's reviews of evidence, policies or
 * access.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getWorkItemReview } from '@/app-layer/usecases/pm/work-item-review';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getWorkItemReview(ctx, params.workItemId));
    }),
);
