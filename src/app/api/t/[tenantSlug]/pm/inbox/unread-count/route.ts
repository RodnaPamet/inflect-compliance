/**
 * The unread count of my PM Inbox, for the module's rail (GET, `pm.view`;
 * Islestone module A12f). At most 100: the rail shows "99+" from there.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { countPmInboxUnread } from '@/app-layer/usecases/pm/inbox';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm.view', async (_req: NextRequest, _args, ctx) => jsonResponse(await countPmInboxUnread(ctx))),
);
