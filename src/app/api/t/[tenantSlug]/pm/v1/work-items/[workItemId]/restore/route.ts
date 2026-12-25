/**
 * PM public API v1: `/work-items/[workItemId]/restore` (POST).
 *
 * (Islestone module A37b; Islestone's route of the same path, same licensor.)
 * The door is `withPmApiKey`; the answers are in `src/lib/pm/api/v1/routes.ts`.
 */
import { getWorkItem, restoreWorkItem } from '@/app-layer/usecases/pm/work-item';
import { withApiErrorHandling } from '@/lib/errors/api';
import { withPmApiKey } from '@/lib/pm/api/v1/context';
import { serializeWorkItem } from '@/lib/pm/api/v1/serialize';
import { requirePermission } from '@/lib/security/permission-middleware';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>(
        'pm_work_items.delete',
        withPmApiKey<{ tenantSlug: string; workItemId: string }>('pm_work_items:delete', async (_req, { params, ctx }) => {
            await restoreWorkItem(ctx, params.workItemId);
            return serializeWorkItem(await getWorkItem(ctx, params.workItemId));
        }),
    ),
    { rateLimit: false },
);
