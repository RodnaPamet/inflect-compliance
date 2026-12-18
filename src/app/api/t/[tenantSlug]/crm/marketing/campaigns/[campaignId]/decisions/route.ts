import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { badRequest } from '@/lib/errors/types';
import { decideCrmCampaign } from '@/app-layer/usecases/crm/campaign-decisions';
import { CrmCampaignDecisionBody } from '@/app-layer/schemas/crm/marketing.schemas';

/**
 * Decide one step of a campaign (P09.2): a marketer submits, withdraws or
 * archives it; an approver (`crm.campaigns_approve`, a person who neither
 * wrote the current message, froze the audience nor submitted it) approves or
 * returns it; either cancels it. The route admits every CRM reader; the
 * usecase asks the step's own key. The body names the step, the version read
 * and one command id (`commandId`, or the `Idempotency-Key` header).
 *
 * 201 with the campaign and the decision; 200 for the same command again;
 * 409 `CRM_CAMPAIGN_COMMAND_REUSED`, `CRM_STALE_VERSION`,
 * `CRM_CAMPAIGN_STEP_NOT_ALLOWED`, `CRM_CAMPAIGN_TEST_SEND_REQUIRED`; 403
 * `CRM_CAMPAIGN_SELF_APPROVAL` for one's own work.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, campaignId: string }>('crm.view', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmCampaignDecisionBody);
        const commandId = body.commandId ?? req.headers.get('idempotency-key') ?? undefined;
        if (!commandId) {
            throw badRequest('Send a command id, in the body or the Idempotency-Key header.', { reason: 'CRM_COMMAND_ID_REQUIRED' });
        }
        const result = await decideCrmCampaign(ctx, params.campaignId, { ...body, commandId });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
