/**
 * One team with its workflow states: read, rename, set what it estimates in
 * (A19a), delete (refused while it has projects). (Islestone module A2; Islestone's route of the same path,
 * same licensor.)
 *
 * Keys: reads take `pm_projects.view`; teams, workflows, types and labels are
 * changed under `pm_admin.manage`; projects under `pm_projects.create`,
 * `.edit` and `.archive`. The usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { deleteTeam, getTeam, updateTeam } from '@/app-layer/usecases/pm/team';
import { UpdateTeamSchema } from '@/app-layer/schemas/pm/work-config.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; teamId: string }>('pm_projects.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getTeam(ctx, params.teamId));
    }),
);

export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; teamId: string }>('pm_admin.manage', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, UpdateTeamSchema);
        return jsonResponse(await updateTeam(ctx, params.teamId, input));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; teamId: string }>('pm_admin.manage', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await deleteTeam(ctx, params.teamId));
    }),
);
