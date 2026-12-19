/**
 * A project's milestones, each with its derived progress and "late": list
 * (GET) and create (POST). (Islestone module A7a; Islestone's route of the
 * same path, same licensor.)
 *
 * Keys: a project's milestones are read under `pm_projects.view` and
 * changed under `pm_projects.edit` (Islestone's decision 72). The usecase
 * asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { createMilestone, listMilestones } from '@/app-layer/usecases/pm/milestone';
import { CreateMilestoneSchema } from '@/app-layer/schemas/pm/milestone.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_projects.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await listMilestones(ctx, params.projectId));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_projects.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, CreateMilestoneSchema);
        return jsonResponse(await createMilestone(ctx, params.projectId, input), { status: 201 });
    }),
);
