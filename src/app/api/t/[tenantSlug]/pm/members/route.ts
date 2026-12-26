/**
 * The members a PM picker offers (Islestone module A3; Islestone's
 * `GET /users/assignable`): the ACTIVE members holding a role in the module
 * that sees its projects; `?projectId=` those who see that one.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { ListMembersQuery } from '@/app-layer/schemas/pm/work-config.schemas';
import { listPmMembers } from '@/app-layer/usecases/pm/work-item-views';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_work_items.view', async (req: NextRequest, _args, ctx) =>
        jsonResponse(await listPmMembers(ctx, ListMembersQuery.parse(Object.fromEntries(req.nextUrl.searchParams)))),
    ),
);
