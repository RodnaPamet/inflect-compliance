/**
 * A PM checklist's versions, newest first, with their sizes: read-only, since a
 * version never changes. (Islestone module A33a; Islestone's route of the same
 * path, sub-phase 4.5a, same licensor.)
 *
 * Key: `pm_checklists.view`; the usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { listChecklistVersions } from '@/app-layer/usecases/pm/checklist';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; checklistId: string }>('pm_checklists.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await listChecklistVersions(ctx, params.checklistId));
    }),
);
