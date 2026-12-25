/**
 * Stop the agent at work on a work item (Islestone module 6.3a). It stays the
 * item's delegate. Open to whoever may hand work to agents and to the item's
 * assignee, which the usecase asks.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { stopDelegate } from '@/app-layer/usecases/pm/delegate';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.view', async (_req: NextRequest, { params }, ctx) => jsonResponse(await stopDelegate(ctx, params.workItemId))),
);
