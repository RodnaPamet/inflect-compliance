import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { unlinkCrmMailThread } from '@/app-layer/usecases/crm/mail-threads';
import { CrmMailThreadVersionBody } from '@/app-layer/schemas/crm/mail.schemas';

/**
 * Unlink the conversation from its account and person. Only CRM's association changes: the messages, and the mail at the provider, stay as they are.
 * Names the version the caller read: a stale one is 409 `CRM_STALE_VERSION`.
 * A command already in effect is answered as it is (`replayed: true`).
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, threadId: string }>('crm.view', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmMailThreadVersionBody);
        return jsonResponse(await unlinkCrmMailThread(ctx, params.threadId, body));
    }),
);
