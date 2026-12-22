/**
 * "Mentioned in pages": the live pages the caller may read that name the work
 * item, newest first, at most 50; none for a caller without `pm_pages.view`.
 * (Islestone module A26a; Islestone's route of the same path, sub-phase 4.1c,
 * same licensor.) Under `pm_work_items.view`; the usecase asks the module gate
 * and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { listPagesMentioningItem } from '@/app-layer/usecases/pm/work-item-refs';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await listPagesMentioningItem(ctx, params.workItemId));
    }),
);
