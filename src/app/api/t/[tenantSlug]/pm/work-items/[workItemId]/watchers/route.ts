/**
 * A work item's watchers (GET); the caller watches it (POST) or stops
 * (DELETE). (Islestone module A2c; Islestone's route of the same path, same
 * licensor.) The route asks its key; the usecase asks the module gate and the
 * key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { listWatchers, unwatchWorkItem, watchWorkItem } from '@/app-layer/usecases/pm/work-item-collab';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await listWatchers(ctx, params.workItemId));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await watchWorkItem(ctx, params.workItemId));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await unwatchWorkItem(ctx, params.workItemId));
    }),
);
