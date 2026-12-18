import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { resolveCrmMailReply } from '@/app-layer/usecases/crm/mail-replies';
import { CrmMailReplyResolveBody } from '@/app-layer/schemas/crm/mail.schemas';

/**
 * Record what happened to a reply whose outcome is unknown (P08.2): `SENT` or
 * `NOT_SENT`, as its author or a sales manager found in the mailbox. Nothing
 * is sent. Names the version the caller read; a reply with nothing unknown is
 * 409 `CRM_MAIL_REPLY_NOT_UNKNOWN`. The same outcome again is answered as it
 * is (`replayed: true`).
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, replyId: string }>('crm.view', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmMailReplyResolveBody);
        return jsonResponse(await resolveCrmMailReply(ctx, params.replyId, body));
    }),
);
