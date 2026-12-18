import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { badRequest } from '@/lib/errors/types';
import { freezeCrmCampaignAudience } from '@/app-layer/usecases/crm/campaign-decisions';
import { CrmCampaignFreezeBody } from '@/app-layer/schemas/crm/marketing.schemas';

/**
 * Freeze a draft campaign's audience (P09.2): every candidate is decided now
 * and kept with its decision, and the campaign moves to READY. Final. The body
 * names the version read and one command id (`commandId`, or the
 * `Idempotency-Key` header).
 *
 * 201 with the campaign and the decision; 200 for the same command again;
 * 409 `CRM_CAMPAIGN_AUDIENCE_EMPTY` when nobody may be written to,
 * `CRM_STALE_VERSION`, `CRM_CAMPAIGN_STEP_NOT_ALLOWED` once frozen.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, campaignId: string }>('crm.campaigns_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmCampaignFreezeBody);
        const commandId = body.commandId ?? req.headers.get('idempotency-key') ?? undefined;
        if (!commandId) {
            throw badRequest('Send a command id, in the body or the Idempotency-Key header.', { reason: 'CRM_COMMAND_ID_REQUIRED' });
        }
        const result = await freezeCrmCampaignAudience(ctx, params.campaignId, { ...body, commandId });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
