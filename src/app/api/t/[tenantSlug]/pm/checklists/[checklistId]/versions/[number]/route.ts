/**
 * One version of a PM checklist, whole. (Islestone module A33a; Islestone's route
 * of the same path, sub-phase 4.5a, same licensor.)
 *
 * Key: `pm_checklists.view`; the usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getChecklistVersion } from '@/app-layer/usecases/pm/checklist';
import { ChecklistVersionNumberSchema } from '@/app-layer/schemas/pm/checklist.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; checklistId: string; number: string }>('pm_checklists.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getChecklistVersion(ctx, params.checklistId, ChecklistVersionNumberSchema.parse(params.number)));
    }),
);
