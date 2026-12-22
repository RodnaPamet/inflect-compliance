/**
 * Everything unread in my PM Inbox, read (POST, `pm.view`; Islestone module
 * A12f; the "mark all read" of Islestone's `POST /notifications/bulk`, same
 * licensor). The other products' bells are not touched.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { markPmInboxRead } from '@/app-layer/usecases/pm/inbox';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm.view', async (_req: NextRequest, _args, ctx) => jsonResponse(await markPmInboxRead(ctx))),
);
