/**
 * PM public API v1: `/work-items/[workItemId]/relations/[relationId]` (DELETE).
 *
 * (Islestone module A37b; Islestone's route of the same path, same licensor.)
 * The door is `withPmApiKey`; the answers are in `src/lib/pm/api/v1/routes.ts`.
 */
import { resolveApiWorkItemId } from '@/app-layer/usecases/pm/api-v1';
import { removeWorkItemRelation } from '@/app-layer/usecases/pm/work-item-relations';
import { withApiErrorHandling } from '@/lib/errors/api';
import { withPmApiKey } from '@/lib/pm/api/v1/context';
import { requirePermission } from '@/lib/security/permission-middleware';

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string; relationId: string }>(
        'pm_work_items.edit',
        withPmApiKey<{ tenantSlug: string; workItemId: string; relationId: string }>('pm_work_items:write', async (_req, { params, ctx }) => {
            await removeWorkItemRelation(ctx, await resolveApiWorkItemId(ctx, params.workItemId), params.relationId);
            return { id: params.relationId, deleted: true as const };
        }),
    ),
    { rateLimit: false },
);
