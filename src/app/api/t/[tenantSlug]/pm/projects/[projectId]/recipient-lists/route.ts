/**
 * A project's own recipient lists: list (GET, `?includeArchived=1` for the
 * archived ones too) and create (POST). (Islestone module A12g; Islestone's route of the
 * same path, same licensor; its owner decision 140.)
 *
 * Keys: read under `pm_projects.view`, changed under `pm_projects.edit`. The
 * usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { createRecipientList, listProjectRecipientLists } from '@/app-layer/usecases/pm/recipient-list';
import { CreateRecipientListSchema, ListProjectRecipientListsQuerySchema } from '@/app-layer/schemas/pm/recipient-list.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_projects.view', async (req: NextRequest, { params }, ctx) => {
        const q = ListProjectRecipientListsQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listProjectRecipientLists(ctx, params.projectId, { includeArchived: q.includeArchived === '1' }));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_projects.edit', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(await createRecipientList(ctx, params.projectId, await parseJsonBody(req, CreateRecipientListSchema)), { status: 201 });
    }),
);
