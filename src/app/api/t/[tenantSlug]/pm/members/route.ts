/**
 * The members a PM picker offers (Islestone module A3; Islestone's
 * `GET /users/assignable`): the ACTIVE members holding a role in the module
 * that sees its projects.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { listPmMembers } from '@/app-layer/usecases/pm/work-item-views';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_work_items.view', async (_req: NextRequest, _args, ctx) => jsonResponse(await listPmMembers(ctx))),
);
