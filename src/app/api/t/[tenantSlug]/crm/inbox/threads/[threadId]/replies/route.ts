import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { badRequest } from '@/lib/errors/types';
import { queueCrmMailReply } from '@/app-layer/usecases/crm/mail-replies';
import { CrmMailReplyBody } from '@/app-layer/schemas/crm/mail.schemas';

/**
 * Queue a reply on the conversation (P08.2): to the sender of its latest
 * inbound message, from its mailbox, sent later by the send job, which asks
 * everything again first. Takes the conversation's assignee or a sales
 * manager, a mailbox whose replies are on, and a recipient who has not asked
 * not to be written to. The body carries the text and one command id
 * (`commandId`, or the `Idempotency-Key` header).
 *
 * 201 with the queued reply; 200 for the same command again; 409
 * `CRM_MAIL_REPLY_COMMAND_REUSED` for the id with anything changed,
 * `CRM_MAIL_RECIPIENT_SUPPRESSED`, `CRM_MAIL_REPLY_NOT_ENABLED`,
 * `CRM_MAIL_THREAD_CLOSED` or `CRM_MAIL_REPLY_NO_RECIPIENT`.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, threadId: string }>('crm.view', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmMailReplyBody);
        const commandId = body.commandId ?? req.headers.get('idempotency-key') ?? undefined;
        if (!commandId) {
            throw badRequest('Send a command id with the reply, in the body or the Idempotency-Key header.', {
                reason: 'CRM_COMMAND_ID_REQUIRED',
            });
        }
        const result = await queueCrmMailReply(ctx, params.threadId, { body: body.body, commandId });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
