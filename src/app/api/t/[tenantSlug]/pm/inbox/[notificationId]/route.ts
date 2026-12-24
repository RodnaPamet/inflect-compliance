/**
 * One row of my PM Inbox: read or unread, Done or back in the Inbox (PATCH
 * `{ read?, done? }`, `pm.view`; Islestone module A12f; Islestone's
 * `PATCH /notifications/:id`, same licensor). A row that is not the caller's
 * changes nothing, and the answer says so (`updated: 0`).
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { InboxChangeSchema } from '@/app-layer/schemas/pm/notification.schemas';
import { updatePmInboxRow } from '@/app-layer/usecases/pm/inbox';
import { parseJsonBody } from '@/lib/validation/route';

export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; notificationId: string }>('pm.view', async (req: NextRequest, { params }, ctx) => {
        const change = await parseJsonBody(req, InboxChangeSchema);
        return jsonResponse(await updatePmInboxRow(ctx, params.notificationId, change));
    }),
);
