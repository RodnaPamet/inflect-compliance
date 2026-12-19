/**
 * One project: read, rename or re-prefix (PATCH), delete (its items are hidden
 * until it is restored). (Islestone module A2; Islestone's route of the same
 * path, same licensor.)
 *
 * Keys: reads take `pm_projects.view`; teams, workflows, types and labels are
 * changed under `pm_admin.manage`; projects under `pm_projects.create`,
 * `.edit` and `.archive`. The usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { deleteProject, getProject, updateProject } from '@/app-layer/usecases/pm/project';
import { UpdateProjectSchema } from '@/app-layer/schemas/pm/work-config.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_projects.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getProject(ctx, params.projectId));
    }),
);

export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_projects.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, UpdateProjectSchema);
        return jsonResponse(await updateProject(ctx, params.projectId, input));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_projects.archive', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await deleteProject(ctx, params.projectId));
    }),
);
