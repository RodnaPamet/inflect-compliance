/**
 * Work item types: list (`?includeArchived=true`) and create. (Islestone
 * module A2; Islestone's route of the same path, same licensor.)
 *
 * Keys: reads take `pm_projects.view`; teams, workflows, types and labels are
 * changed under `pm_admin.manage`; projects under `pm_projects.create`,
 * `.edit` and `.archive`. The usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { createWorkItemType, listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { CreateWorkItemTypeSchema, IncludeArchivedQuery } from '@/app-layer/schemas/pm/work-config.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_projects.view', async (req: NextRequest, _args, ctx) => {
        const query = IncludeArchivedQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listWorkItemTypes(ctx, query));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_admin.manage', async (req: NextRequest, _args, ctx) => {
        const input = await parseJsonBody(req, CreateWorkItemTypeSchema);
        return jsonResponse(await createWorkItemType(ctx, input), { status: 201 });
    }),
);
