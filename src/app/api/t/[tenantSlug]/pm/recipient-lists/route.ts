/**
 * The module's recipient lists: GET lists the workspace's own
 * (`?includeArchived=1`), or the live lists usable on one project's items
 * (`?projectId=`: the workspace's and the project's) or on any visible
 * project's (`?usable=1`); POST creates a workspace list. (Islestone module A12g; Islestone's route of the
 * same path, same licensor; its owner decision 140.)
 *
 * Keys: read under `pm_projects.view`, changed under `pm_admin.manage`. The
 * usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { createRecipientList, listRecipientLists } from '@/app-layer/usecases/pm/recipient-list';
import { CreateRecipientListSchema, ListRecipientListsQuerySchema } from '@/app-layer/schemas/pm/recipient-list.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_projects.view', async (req: NextRequest, _args, ctx) => {
        const q = ListRecipientListsQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listRecipientLists(ctx, { projectId: q.projectId, usable: q.usable === '1', includeArchived: q.includeArchived === '1' }));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_admin.manage', async (req: NextRequest, _args, ctx) => {
        return jsonResponse(await createRecipientList(ctx, null, await parseJsonBody(req, CreateRecipientListSchema)), { status: 201 });
    }),
);
