/**
 * Save a PM project's checklist as a new version, naming the version it was based
 * on in `If-Match` (428 without, 409 `VERSION_CONFLICT` when it moved). It is read
 * at `/pm/checklists/:checklistId`, the one address of either scope. (Islestone
 * module A33a; Islestone's route of the same path, sub-phase 4.5a, same licensor;
 * its owner decisions 467 and 468.)
 *
 * Key: `pm_checklists.manage`; the usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { requirePermission } from '@/lib/security/permission-middleware';
import { saveChecklistVersion } from '@/app-layer/usecases/pm/checklist';
import { ChecklistContentSchema } from '@/app-layer/schemas/pm/checklist.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string; checklistId: string }>('pm_checklists.manage', async (req: NextRequest, { params }, ctx) => {
        const expected = expectedVersionFrom(req);
        return jsonResponse(await saveChecklistVersion(ctx, params.projectId, params.checklistId, await parseJsonBody(req, ChecklistContentSchema), expected));
    }),
);
