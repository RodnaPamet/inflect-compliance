/**
 * My PM Inbox, a page of one view (GET `?view=unread|all|done&type=&cursor=&limit=`,
 * `pm.view`; Islestone module A12f; the Inbox half of Islestone's
 * `GET /notifications`, same licensor; its owner decision 134). Every row is
 * the caller's own, and shown only while they may still see its record.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { InboxQuerySchema } from '@/app-layer/schemas/pm/notification.schemas';
import { listPmInbox } from '@/app-layer/usecases/pm/inbox';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm.view', async (req: NextRequest, _args, ctx) => {
        const query = InboxQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listPmInbox(ctx, query));
    }),
);
