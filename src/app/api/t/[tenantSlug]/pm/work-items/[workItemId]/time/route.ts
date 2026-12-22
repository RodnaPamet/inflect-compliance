/**
 * An item's time (GET): its total, the caller's own, and its entries newest
 * first, 50 a page (`?cursor=`). (Islestone module A19c; Islestone's route of
 * the same path, same licensor; its owner decision 266.) The route asks
 * `pm_work_items.view`; the usecase asks the module gate and the key again,
 * then `pm_time.view` (everyone's entries and the total) or `pm_time.track`
 * (only one's own), and refuses neither with an audited 403.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getWorkItemTime } from '@/app-layer/usecases/pm/time-entry';
import { WorkItemTimeQuerySchema } from '@/app-layer/schemas/pm/time-entry.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.view', async (req: NextRequest, { params }, ctx) => {
        const query = WorkItemTimeQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getWorkItemTime(ctx, params.workItemId, query));
    }),
);
