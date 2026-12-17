import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { assignCrmMailThread } from '@/app-layer/usecases/crm/mail-threads';
import { CrmMailThreadAssignBody } from '@/app-layer/schemas/crm/mail.schemas';

/**
 * Give the conversation to a member of its mailbox, or to nobody (`null`). Taking an unassigned one, or leaving one's own, is any member's; anything else is a sales manager's (403 `CRM_TEAM_MANAGE_REQUIRED`).
 * Names the version the caller read: a stale one is 409 `CRM_STALE_VERSION`.
 * A command already in effect is answered as it is (`replayed: true`).
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, threadId: string }>('crm.view', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmMailThreadAssignBody);
        return jsonResponse(await assignCrmMailThread(ctx, params.threadId, body));
    }),
);
