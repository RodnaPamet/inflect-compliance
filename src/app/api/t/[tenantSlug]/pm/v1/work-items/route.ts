/**
 * PM public API v1: `/work-items` (GET, POST).
 *
 * (Islestone module A37b; Islestone's route of the same path, same licensor.)
 * The door is `withPmApiKey`; the answers are in `src/lib/pm/api/v1/routes.ts`.
 */
import { splitListQuery } from '@/app-layer/schemas/pm/work-item.schemas';
import { createWorkItem, getWorkItem, listWorkItems } from '@/app-layer/usecases/pm/work-item';
import { withApiErrorHandling } from '@/lib/errors/api';
import { created, withPmApiKey } from '@/lib/pm/api/v1/context';
import { parseQuery } from '@/lib/pm/api/v1/query';
import { CreateWorkItemRequest, WorkItemListQuery } from '@/lib/pm/api/v1/schemas';
import { serializePageInfo, serializeWorkItem, serializeWorkItemSummary, toCreateInput, toListQuery } from '@/lib/pm/api/v1/serialize';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    requirePermission(
        'pm_work_items.view',
        withPmApiKey('pm_work_items:read', async (req, { ctx }) => {
            const q = toListQuery(parseQuery(req, WorkItemListQuery));
            const page = await listWorkItems(ctx, { ...q, customFields: splitListQuery(req.nextUrl.searchParams).customFields });
            return { items: page.items.map(serializeWorkItemSummary), pageInfo: serializePageInfo(page.pageInfo) };
        }),
    ),
    { rateLimit: false },
);

export const POST = withApiErrorHandling(
    requirePermission(
        'pm_work_items.create',
        withPmApiKey('pm_work_items:write', async (_req, { ctx, body }) => {
            const item = await createWorkItem(ctx, toCreateInput(CreateWorkItemRequest.parse(body)));
            return created(serializeWorkItem(await getWorkItem(ctx, item.id)));
        }),
    ),
    { rateLimit: false },
);
