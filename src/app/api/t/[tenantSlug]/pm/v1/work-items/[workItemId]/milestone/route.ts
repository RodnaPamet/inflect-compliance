/**
 * PM public API v1: `/work-items/[workItemId]/milestone` (PUT).
 *
 * (Islestone module A37b; Islestone's route of the same path, same licensor.)
 * The door is `withPmApiKey`; the answers are in `src/lib/pm/api/v1/routes.ts`.
 */
import { resolveApiWorkItemId } from '@/app-layer/usecases/pm/api-v1';
import { setWorkItemMilestone } from '@/app-layer/usecases/pm/milestone';
import { withApiErrorHandling } from '@/lib/errors/api';
import { withPmApiKey } from '@/lib/pm/api/v1/context';
import { SetMilestoneRequest } from '@/lib/pm/api/v1/schemas';
import { serializeWorkItem } from '@/lib/pm/api/v1/serialize';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { requirePermission } from '@/lib/security/permission-middleware';

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>(
        'pm_work_items.edit',
        withPmApiKey<{ tenantSlug: string; workItemId: string }>('pm_work_items:write', async (req, { params, ctx, body }) => {
            const input = SetMilestoneRequest.parse(body);
            const id = await resolveApiWorkItemId(ctx, params.workItemId);
            return serializeWorkItem(await setWorkItemMilestone(ctx, id, { milestoneId: input.milestoneId }, expectedVersionFrom(req)));
        }),
    ),
    { rateLimit: false },
);
