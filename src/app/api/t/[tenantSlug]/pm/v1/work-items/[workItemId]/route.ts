/**
 * PM public API v1: `/work-items/[workItemId]` (GET, PATCH, DELETE).
 *
 * (Islestone module A37b; Islestone's route of the same path, same licensor.)
 * The door is `withPmApiKey`; the answers are in `src/lib/pm/api/v1/routes.ts`.
 */
import { resolveApiWorkItemId, updateApiWorkItem } from '@/app-layer/usecases/pm/api-v1';
import { deleteWorkItem, getWorkItem } from '@/app-layer/usecases/pm/work-item';
import { withApiErrorHandling } from '@/lib/errors/api';
import { withPmApiKey } from '@/lib/pm/api/v1/context';
import { UpdateWorkItemRequest } from '@/lib/pm/api/v1/schemas';
import { serializeWorkItem, toUpdateInput } from '@/lib/pm/api/v1/serialize';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>(
        'pm_work_items.view',
        withPmApiKey<{ tenantSlug: string; workItemId: string }>('pm_work_items:read', async (_req, { params, ctx }) => {
            const item = await getWorkItem(ctx, await resolveApiWorkItemId(ctx, params.workItemId));
            return serializeWorkItem(item);
        }),
    ),
    { rateLimit: false },
);

export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>(
        'pm_work_items.edit',
        withPmApiKey<{ tenantSlug: string; workItemId: string }>('pm_work_items:write', async (req, { params, ctx, body }) => {
            const change = toUpdateInput(UpdateWorkItemRequest.parse(body));
            const expected = expectedVersionFrom(req);
            return serializeWorkItem(await updateApiWorkItem(ctx, await resolveApiWorkItemId(ctx, params.workItemId), change, expected));
        }),
    ),
    { rateLimit: false },
);

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>(
        'pm_work_items.delete',
        withPmApiKey<{ tenantSlug: string; workItemId: string }>('pm_work_items:delete', async (_req, { params, ctx }) => {
            const id = await resolveApiWorkItemId(ctx, params.workItemId);
            const result = await deleteWorkItem(ctx, id);
            return { id, deleted: true as const, deletedCount: result.count };
        }),
    ),
    { rateLimit: false },
);
