/**
 * PM public API v1: `/work-items/[workItemId]/comments/[commentId]` (PATCH, DELETE).
 *
 * (Islestone module A37b; Islestone's route of the same path, same licensor.)
 * The door is `withPmApiKey`; the answers are in `src/lib/pm/api/v1/routes.ts`.
 */
import { getApiComment, resolveApiWorkItemId } from '@/app-layer/usecases/pm/api-v1';
import { deleteComment, editComment } from '@/app-layer/usecases/pm/work-item-collab';
import { withApiErrorHandling } from '@/lib/errors/api';
import { withPmApiKey } from '@/lib/pm/api/v1/context';
import { CommentRequest } from '@/lib/pm/api/v1/schemas';
import { serializeComment } from '@/lib/pm/api/v1/serialize';
import { requirePermission } from '@/lib/security/permission-middleware';

export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string; commentId: string }>(
        'pm_work_items.comment',
        withPmApiKey<{ tenantSlug: string; workItemId: string; commentId: string }>('pm_comments:write', async (_req, { params, ctx, body }) => {
            const input = CommentRequest.parse(body);
            const id = await resolveApiWorkItemId(ctx, params.workItemId);
            await editComment(ctx, id, params.commentId, { body: input.body });
            return serializeComment(await getApiComment(ctx, id, params.commentId), id);
        }),
    ),
    { rateLimit: false },
);

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string; commentId: string }>(
        'pm_work_items.comment',
        withPmApiKey<{ tenantSlug: string; workItemId: string; commentId: string }>('pm_comments:write', async (_req, { params, ctx }) => {
            await deleteComment(ctx, await resolveApiWorkItemId(ctx, params.workItemId), params.commentId);
            return { id: params.commentId, deleted: true as const };
        }),
    ),
    { rateLimit: false },
);
