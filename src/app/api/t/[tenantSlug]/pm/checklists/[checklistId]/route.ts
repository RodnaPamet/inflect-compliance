/**
 * One PM checklist: GET reads any checklist the caller sees, either scope, with its
 * current version; PUT saves a workspace checklist as a new version, naming the
 * version it was based on in `If-Match` (428 without, 409 `VERSION_CONFLICT` when
 * it moved). A project's checklist is saved under its project's path; here it is
 * a 404. (Islestone module A33a; Islestone's route of the same path, sub-phase
 * 4.5a, same licensor; its owner decisions 467 and 468.)
 *
 * Keys: `pm_checklists.view` / `pm_checklists.manage`; the usecase asks the module
 * gate and the key again, and `pm_admin.manage` for the save.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getChecklist, saveChecklistVersion } from '@/app-layer/usecases/pm/checklist';
import { ChecklistContentSchema } from '@/app-layer/schemas/pm/checklist.schemas';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { tenantSlug: string; checklistId: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('pm_checklists.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getChecklist(ctx, params.checklistId));
    }),
);

export const PUT = withApiErrorHandling(
    requirePermission<Params>('pm_checklists.manage', async (req: NextRequest, { params }, ctx) => {
        const expected = expectedVersionFrom(req);
        return jsonResponse(await saveChecklistVersion(ctx, null, params.checklistId, await parseJsonBody(req, ChecklistContentSchema), expected));
    }),
);
