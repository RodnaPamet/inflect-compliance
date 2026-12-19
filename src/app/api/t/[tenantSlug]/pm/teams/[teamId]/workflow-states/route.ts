/**
 * A team's workflow states: list (`?includeArchived=true`) and create.
 * (Islestone module A2; Islestone's route of the same path, same licensor.)
 *
 * Keys: reads take `pm_projects.view`; teams, workflows, types and labels are
 * changed under `pm_admin.manage`; projects under `pm_projects.create`,
 * `.edit` and `.archive`. The usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { createWorkflowState, listWorkflowStates } from '@/app-layer/usecases/pm/workflow-state';
import { CreateWorkflowStateSchema, IncludeArchivedQuery } from '@/app-layer/schemas/pm/work-config.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; teamId: string }>('pm_projects.view', async (req: NextRequest, { params }, ctx) => {
        const query = IncludeArchivedQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listWorkflowStates(ctx, params.teamId, query));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; teamId: string }>('pm_admin.manage', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, CreateWorkflowStateSchema);
        return jsonResponse(await createWorkflowState(ctx, params.teamId, input), { status: 201 });
    }),
);
