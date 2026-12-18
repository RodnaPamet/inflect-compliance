import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { badRequest } from '@/lib/errors/types';
import { reviseCrmCampaign } from '@/app-layer/usecases/crm/campaign-revisions';
import { CrmCampaignRevisionBody } from '@/app-layer/schemas/crm/marketing.schemas';

/**
 * Write a campaign's message (P09.2): subject and text in Bulgarian and in
 * English, an optional published intake form with the page it is on, and an
 * optional review page. A new revision becomes current; on a submitted or
 * approved campaign it withdraws the approval and the campaign returns to
 * READY. The body names the version read and one command id (`commandId`, or
 * the `Idempotency-Key` header).
 *
 * 201 with the campaign and the revision; 200 for the same command again, or
 * when the message equals the current one (`unchanged`, nothing written); 409
 * `CRM_CAMPAIGN_COMMAND_REUSED` for the id with anything changed,
 * `CRM_STALE_VERSION`, `CRM_CAMPAIGN_CONTENT_LOCKED` once sending has begun.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, campaignId: string }>('crm.campaigns_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmCampaignRevisionBody);
        const commandId = body.commandId ?? req.headers.get('idempotency-key') ?? undefined;
        if (!commandId) {
            throw badRequest('Send a command id, in the body or the Idempotency-Key header.', { reason: 'CRM_COMMAND_ID_REQUIRED' });
        }
        const result = await reviseCrmCampaign(ctx, params.campaignId, { ...body, commandId });
        return jsonResponse(result, { status: result.replayed || result.unchanged ? 200 : 201 });
    }),
);
