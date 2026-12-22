/**
 * A PM project's own checklists: GET lists them (`?includeArchived=1`), POST creates
 * one with its version 1. An unknown or invisible project is a 404; an archived
 * one is read-only. (Islestone module A33a; Islestone's route of the same path,
 * sub-phase 4.5a, same licensor; its owner decision 467.)
 *
 * Keys: `pm_checklists.view` / `pm_checklists.manage`; the usecase asks the module
 * gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { createChecklist, listChecklists } from '@/app-layer/usecases/pm/checklist';
import { ChecklistContentSchema, ListProjectChecklistsQuerySchema } from '@/app-layer/schemas/pm/checklist.schemas';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { tenantSlug: string; projectId: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('pm_checklists.view', async (req: NextRequest, { params }, ctx) => {
        const q = ListProjectChecklistsQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listChecklists(ctx, { projectId: params.projectId, includeArchived: q.includeArchived === '1' }));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<Params>('pm_checklists.manage', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(await createChecklist(ctx, params.projectId, await parseJsonBody(req, ChecklistContentSchema)), { status: 201 });
    }),
);
