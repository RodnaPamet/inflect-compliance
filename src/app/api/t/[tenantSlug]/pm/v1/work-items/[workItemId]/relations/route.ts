/**
 * PM public API v1: `/work-items/[workItemId]/relations` (GET, POST).
 *
 * (Islestone module A37b; Islestone's route of the same path, same licensor.)
 * The door is `withPmApiKey`; the answers are in `src/lib/pm/api/v1/routes.ts`.
 */
import { resolveApiWorkItemId } from '@/app-layer/usecases/pm/api-v1';
import { addWorkItemRelation, listWorkItemRelations } from '@/app-layer/usecases/pm/work-item-relations';
import { withApiErrorHandling } from '@/lib/errors/api';
import { notFound } from '@/lib/errors/types';
import { created, withPmApiKey } from '@/lib/pm/api/v1/context';
import { CreateRelationRequest } from '@/lib/pm/api/v1/schemas';
import { serializeRelations } from '@/lib/pm/api/v1/serialize';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>(
        'pm_work_items.view',
        withPmApiKey<{ tenantSlug: string; workItemId: string }>('pm_work_items:read', async (_req, { params, ctx }) => ({
            items: serializeRelations(await listWorkItemRelations(ctx, await resolveApiWorkItemId(ctx, params.workItemId))),
        })),
    ),
    { rateLimit: false },
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>(
        'pm_work_items.edit',
        withPmApiKey<{ tenantSlug: string; workItemId: string }>('pm_work_items:write', async (_req, { params, ctx, body }) => {
            const input = CreateRelationRequest.parse(body);
            const id = await resolveApiWorkItemId(ctx, params.workItemId);
            const relation = await addWorkItemRelation(ctx, id, { type: input.type, toId: await resolveApiWorkItemId(ctx, input.workItemId) });
            // The relation as this item's list reads it (its direction, the other end as the key's person sees it).
            const answered = serializeRelations(await listWorkItemRelations(ctx, id)).find((r) => r.id === relation.id);
            if (!answered) throw notFound('Relation not found');
            return created(answered);
        }),
    ),
    { rateLimit: false },
);
