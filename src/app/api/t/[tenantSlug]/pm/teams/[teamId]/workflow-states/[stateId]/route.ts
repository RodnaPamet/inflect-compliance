/**
 * One workflow state: rename, reorder, archive, make default (PATCH); delete,
 * moving its items to `?moveToStateId=` (DELETE). The category never changes.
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
import { deleteWorkflowState, updateWorkflowState } from '@/app-layer/usecases/pm/workflow-state';
import { DeleteWorkflowStateSchema, UpdateWorkflowStateSchema } from '@/app-layer/schemas/pm/work-config.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; teamId: string; stateId: string }>('pm_admin.manage', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, UpdateWorkflowStateSchema);
        return jsonResponse(await updateWorkflowState(ctx, params.teamId, params.stateId, input));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; teamId: string; stateId: string }>('pm_admin.manage', async (req: NextRequest, { params }, ctx) => {
        const input = DeleteWorkflowStateSchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await deleteWorkflowState(ctx, params.teamId, params.stateId, input));
    }),
);
