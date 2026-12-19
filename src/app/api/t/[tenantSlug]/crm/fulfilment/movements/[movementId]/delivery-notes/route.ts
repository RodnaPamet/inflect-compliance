import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { badRequest } from '@/lib/errors/types';
import { CrmDeliveryNoteIssueBody } from '@/app-layer/schemas/crm/delivery-note.schemas';
import { issueCrmDeliveryNote } from '@/app-layer/usecases/crm/delivery-notes';

/**
 * Issue a delivery's note (P10.3): numbered, rendered once and stored with
 * its SHA-256 on the order's timeline. One note per delivery. 201 with the
 * note; 200 for the same command again; 409 when the delivery already has
 * a note, the template changed or was retired, or the command id was used
 * for another note.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, movementId: string }>('crm.fulfilment', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmDeliveryNoteIssueBody);
        const commandId = body.commandId ?? req.headers.get('idempotency-key') ?? undefined;
        if (!commandId) {
            throw badRequest('Send a command id with the step, in the body or the Idempotency-Key header.', {
                reason: 'CRM_COMMAND_ID_REQUIRED',
            });
        }
        const result = await issueCrmDeliveryNote(ctx, params.movementId, { ...body, commandId });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
