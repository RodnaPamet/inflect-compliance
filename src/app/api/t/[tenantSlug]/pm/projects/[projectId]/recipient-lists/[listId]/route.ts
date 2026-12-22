/**
 * Read one of a project's recipient lists (GET), rename it or change its
 * description (PATCH). A list is archived, never deleted. (Islestone module A12g; Islestone's route of the
 * same path, same licensor; its owner decisions 140 and
 * 141.)
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getRecipientList, updateRecipientList } from '@/app-layer/usecases/pm/recipient-list';
import { UpdateRecipientListSchema } from '@/app-layer/schemas/pm/recipient-list.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string; listId: string }>('pm_projects.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getRecipientList(ctx, params.projectId, params.listId));
    }),
);

export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string; listId: string }>('pm_projects.edit', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(await updateRecipientList(ctx, params.projectId, params.listId, await parseJsonBody(req, UpdateRecipientListSchema)));
    }),
);
