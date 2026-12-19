/**
 * One label: rename and recolour (PATCH); delete, detaching it from its items
 * (DELETE). (Islestone module A2; Islestone's route of the same path, same
 * licensor.)
 *
 * Keys: reads take `pm_projects.view`; teams, workflows, types and labels are
 * changed under `pm_admin.manage`; projects under `pm_projects.create`,
 * `.edit` and `.archive`. The usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { deleteLabel, updateLabel } from '@/app-layer/usecases/pm/label';
import { UpdateLabelSchema } from '@/app-layer/schemas/pm/work-config.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; labelId: string }>('pm_admin.manage', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, UpdateLabelSchema);
        return jsonResponse(await updateLabel(ctx, params.labelId, input));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; labelId: string }>('pm_admin.manage', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await deleteLabel(ctx, params.labelId));
    }),
);
