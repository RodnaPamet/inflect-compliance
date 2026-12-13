import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { badRequest } from '@/lib/errors/types';
import { moveCrmDeal } from '@/app-layer/usecases/crm/deal-moves';
import { CrmDealMoveBody } from '@/app-layer/schemas/crm/deal.schemas';

/**
 * The one move command: a destination stage, the version the caller read and
 * one command id (`commandId`, or the `Idempotency-Key` header). Answers the
 * persisted stage and version. The same command again returns the first
 * result (200); the id with anything changed is 409 `CRM_DEAL_COMMAND_REUSED`;
 * a stale version is 409 `CRM_STALE_VERSION` carrying the deal as it is now.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, dealId: string }>('crm.deals_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmDealMoveBody);
        const commandId = body.commandId ?? req.headers.get('idempotency-key') ?? undefined;
        if (!commandId) {
            throw badRequest('Send a command id with the move, in the body or the Idempotency-Key header.', {
                reason: 'CRM_COMMAND_ID_REQUIRED',
            });
        }
        const result = await moveCrmDeal(ctx, params.dealId, {
            toStageId: body.stageId,
            expectedVersion: body.expectedVersion,
            commandId,
            lostReason: body.lostReason,
            moveNote: body.reason,
            transfer: body.transfer,
            correctsChangeId: body.correctsChangeId,
        });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
