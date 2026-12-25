/**
 * The agents a work item can be handed to now (Islestone module 6.3a). The
 * route asks its key; the usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { listDelegateOptions } from '@/app-layer/usecases/pm/delegate';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_work_items.delegate', async (_req: NextRequest, _routeCtx, ctx) => jsonResponse({ items: await listDelegateOptions(ctx) })),
);
