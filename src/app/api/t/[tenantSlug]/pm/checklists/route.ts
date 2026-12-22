/**
 * The module's checklists: GET lists the workspace's and every visible
 * project's (`?workspace=1`: the workspace's only; `?projectId=`: one project's;
 * `?includeArchived=1`); POST creates a workspace checklist with its version 1.
 * A project's checklists are created under `/pm/projects/:projectId/checklists`.
 * (Islestone module A33a; Islestone's route of the same path, sub-phase 4.5a, same
 * licensor; its owner decision 467.)
 *
 * Keys: `pm_checklists.view` / `pm_checklists.manage`; the usecase asks the module
 * gate and the key again, and `pm_admin.manage` for a workspace checklist.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { createChecklist, listChecklists } from '@/app-layer/usecases/pm/checklist';
import { ChecklistContentSchema, ListChecklistsQuerySchema } from '@/app-layer/schemas/pm/checklist.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_checklists.view', async (req: NextRequest, _args, ctx) => {
        const q = ListChecklistsQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listChecklists(ctx, { projectId: q.projectId, workspaceOnly: q.workspace === '1', includeArchived: q.includeArchived === '1' }));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_checklists.manage', async (req: NextRequest, _args, ctx) => {
        return jsonResponse(await createChecklist(ctx, null, await parseJsonBody(req, ChecklistContentSchema)), { status: 201 });
    }),
);
