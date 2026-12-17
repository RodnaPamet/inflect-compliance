import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { linkCrmMailThread } from '@/app-layer/usecases/crm/mail-threads';
import { CrmMailThreadLinkBody } from '@/app-layer/schemas/crm/mail.schemas';

/**
 * Link the conversation to an account and/or a person the caller may see. A shared conversation is never linked to a private record (409 `CRM_MAIL_THREAD_PRIVATE_RECORD`). The messages stay as they are.
 * Names the version the caller read: a stale one is 409 `CRM_STALE_VERSION`.
 * A command already in effect is answered as it is (`replayed: true`).
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, threadId: string }>('crm.view', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmMailThreadLinkBody);
        return jsonResponse(await linkCrmMailThread(ctx, params.threadId, body));
    }),
);
