import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { shareCrmMailThread } from '@/app-layer/usecases/crm/mail-threads';
import { CrmMailThreadVersionBody } from '@/app-layer/schemas/crm/mail.schemas';

/**
 * Move a private conversation into the shared inbox: a reviewer of private mail only (403 `CRM_MAIL_REVIEW_REQUIRED`). A later message from a private or ambiguous address moves it back.
 * Names the version the caller read: a stale one is 409 `CRM_STALE_VERSION`.
 * A command already in effect is answered as it is (`replayed: true`).
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, threadId: string }>('crm.view', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmMailThreadVersionBody);
        return jsonResponse(await shareCrmMailThread(ctx, params.threadId, body));
    }),
);
