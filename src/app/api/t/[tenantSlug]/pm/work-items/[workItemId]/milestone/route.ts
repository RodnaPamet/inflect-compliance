/**
 * Aim a work item at a milestone of its own project, or clear it
 * (`{ "milestoneId": null }`) (PUT; `If-Match` optional, the version
 * increases). (Islestone module A7a; Islestone's route of the same path,
 * same licensor.) The route asks `pm_work_items.edit`; the usecase asks the
 * module gate and the key again, and every read and write carries project
 * visibility.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { setWorkItemMilestone } from '@/app-layer/usecases/pm/milestone';
import { SetWorkItemMilestoneSchema } from '@/app-layer/schemas/pm/milestone.schemas';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { parseJsonBody } from '@/lib/validation/route';

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, SetWorkItemMilestoneSchema);
        return jsonResponse(await setWorkItemMilestone(ctx, params.workItemId, input, expectedVersionFrom(req)));
    }),
);
