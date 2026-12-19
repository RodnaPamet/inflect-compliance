/**
 * One milestone: read (GET), rename, re-date and reorder (PATCH), delete
 * (DELETE: its items leave it first). (Islestone module A7a; Islestone's
 * route of the same path, same licensor.)
 *
 * Keys: read under `pm_projects.view`, changed under `pm_projects.edit`
 * (Islestone's decision 72). The usecase asks the module gate and the key
 * again; a milestone of another project is a 404.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { deleteMilestone, getMilestone, updateMilestone } from '@/app-layer/usecases/pm/milestone';
import { UpdateMilestoneSchema } from '@/app-layer/schemas/pm/milestone.schemas';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { tenantSlug: string; projectId: string; milestoneId: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('pm_projects.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getMilestone(ctx, params.projectId, params.milestoneId));
    }),
);

export const PATCH = withApiErrorHandling(
    requirePermission<Params>('pm_projects.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, UpdateMilestoneSchema);
        return jsonResponse(await updateMilestone(ctx, params.projectId, params.milestoneId, input));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<Params>('pm_projects.edit', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await deleteMilestone(ctx, params.projectId, params.milestoneId));
    }),
);
