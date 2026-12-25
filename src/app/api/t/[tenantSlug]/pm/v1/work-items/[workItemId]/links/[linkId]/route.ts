/**
 * PM public API v1: `/work-items/[workItemId]/links/[linkId]` (DELETE).
 *
 * (Islestone module A37b; Islestone's route of the same path, same licensor.)
 * The door is `withPmApiKey`; the answers are in `src/lib/pm/api/v1/routes.ts`.
 */
import { resolveApiWorkItemId } from '@/app-layer/usecases/pm/api-v1';
import { removeWorkItemLink } from '@/app-layer/usecases/pm/work-item-collab';
import { withApiErrorHandling } from '@/lib/errors/api';
import { withPmApiKey } from '@/lib/pm/api/v1/context';
import { requirePermission } from '@/lib/security/permission-middleware';

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string; linkId: string }>(
        'pm_work_items.edit',
        withPmApiKey<{ tenantSlug: string; workItemId: string; linkId: string }>('pm_work_items:write', async (_req, { params, ctx }) => {
            await removeWorkItemLink(ctx, await resolveApiWorkItemId(ctx, params.workItemId), params.linkId);
            return { id: params.linkId, deleted: true as const };
        }),
    ),
    { rateLimit: false },
);
