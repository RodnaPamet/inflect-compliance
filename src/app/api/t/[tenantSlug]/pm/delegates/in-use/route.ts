/**
 * The agents that work items the reader sees are handed to: the options of the
 * lists' "Delegate" filter (Islestone module 6.3b, lists). The route asks its
 * key; the usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { listDelegatesInUse } from '@/app-layer/usecases/pm/delegate-lists';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_work_items.view', async (_req: NextRequest, _routeCtx, ctx) => jsonResponse({ items: await listDelegatesInUse(ctx) })),
);
