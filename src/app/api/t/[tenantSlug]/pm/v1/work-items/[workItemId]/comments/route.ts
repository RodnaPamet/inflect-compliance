/**
 * PM public API v1: `/work-items/[workItemId]/comments` (GET, POST).
 *
 * (Islestone module A37b; Islestone's route of the same path, same licensor.)
 * The door is `withPmApiKey`; the answers are in `src/lib/pm/api/v1/routes.ts`.
 */
import { resolveApiWorkItemId } from '@/app-layer/usecases/pm/api-v1';
import { addComment, listComments } from '@/app-layer/usecases/pm/work-item-collab';
import { withApiErrorHandling } from '@/lib/errors/api';
import { created, withPmApiKey } from '@/lib/pm/api/v1/context';
import { parseQuery } from '@/lib/pm/api/v1/query';
import { CommentRequest, PageQuery } from '@/lib/pm/api/v1/schemas';
import { serializeComment, serializePageInfo } from '@/lib/pm/api/v1/serialize';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>(
        'pm_work_items.view',
        withPmApiKey<{ tenantSlug: string; workItemId: string }>('pm_work_items:read', async (req, { params, ctx }) => {
            const id = await resolveApiWorkItemId(ctx, params.workItemId);
            const page = await listComments(ctx, id, parseQuery(req, PageQuery));
            return { items: page.items.map((c) => serializeComment(c, id)), pageInfo: serializePageInfo(page.pageInfo) };
        }),
    ),
    { rateLimit: false },
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>(
        'pm_work_items.comment',
        withPmApiKey<{ tenantSlug: string; workItemId: string }>('pm_comments:write', async (_req, { params, ctx, body }) => {
            const input = CommentRequest.parse(body);
            const id = await resolveApiWorkItemId(ctx, params.workItemId);
            return created(serializeComment(await addComment(ctx, id, { body: input.body }), id));
        }),
    ),
    { rateLimit: false },
);
