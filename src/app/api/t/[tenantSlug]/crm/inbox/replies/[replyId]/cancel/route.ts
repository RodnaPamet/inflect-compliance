import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { cancelCrmMailReply } from '@/app-layer/usecases/crm/mail-replies';
import { CrmMailReplyVersionBody } from '@/app-layer/schemas/crm/mail.schemas';

/**
 * Cancel a reply still waiting to be sent (P08.2): its author or a sales
 * manager. Names the version the caller read: a stale one is 409
 * `CRM_STALE_VERSION`; a reply already claimed for sending is 409
 * `CRM_MAIL_REPLY_NOT_QUEUED`. A reply already cancelled is answered as it is
 * (`replayed: true`).
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, replyId: string }>('crm.view', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmMailReplyVersionBody);
        return jsonResponse(await cancelCrmMailReply(ctx, params.replyId, body));
    }),
);
