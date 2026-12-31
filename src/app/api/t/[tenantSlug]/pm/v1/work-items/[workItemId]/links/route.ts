/**
 * PM public API v1: `/work-items/[workItemId]/links` (GET, POST).
 *
 * (Islestone module A37b; Islestone's route of the same path, same licensor.)
 * The door is `withPmApiKey`; the answers are in `src/lib/pm/api/v1/routes.ts`.
 */
import { resolveApiWorkItemId } from '@/app-layer/usecases/pm/api-v1';
import { addWorkItemLink, listWorkItemLinks } from '@/app-layer/usecases/pm/work-item-collab';
import { withApiErrorHandling } from '@/lib/errors/api';
import { created, withPmApiKey } from '@/lib/pm/api/v1/context';
import { CreateLinkRequest } from '@/lib/pm/api/v1/schemas';
import { serializeLink } from '@/lib/pm/api/v1/serialize';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>(
        'pm_work_items.view',
        withPmApiKey<{ tenantSlug: string; workItemId: string }>('pm_work_items:read', async (_req, { params, ctx }) => ({
            items: (await listWorkItemLinks(ctx, await resolveApiWorkItemId(ctx, params.workItemId))).map(serializeLink),
        })),
    ),
    { rateLimit: false },
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>(
        'pm_work_items.edit',
        withPmApiKey<{ tenantSlug: string; workItemId: string }>('pm_work_items:write', async (_req, { params, ctx, body }) => {
            const input = CreateLinkRequest.parse(body);
            const link = await addWorkItemLink(ctx, await resolveApiWorkItemId(ctx, params.workItemId), { type: input.type, location: input.location, title: input.title ?? null });
            return created(serializeLink(link));
        }),
    ),
    { rateLimit: false },
);
