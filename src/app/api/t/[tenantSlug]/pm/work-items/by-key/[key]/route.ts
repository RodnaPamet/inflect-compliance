/**
 * A work item by its key (`ISL-123`), through a retired prefix or a moved
 * item's old key (`redirected`). (Islestone module A2; Islestone's route of
 * the same path, same licensor.) The route asks its key; the usecase asks the
 * module gate and the key again, and every read and write carries project
 * visibility.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getWorkItemByKey } from '@/app-layer/usecases/pm/work-item';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; key: string }>('pm_work_items.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getWorkItemByKey(ctx, params.key));
    }),
);
