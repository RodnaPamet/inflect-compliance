import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { badRequest } from '@/lib/errors/types';
import { sendCrmCampaignTest } from '@/app-layer/usecases/crm/campaign-revisions';
import { CrmCampaignTestSendBody } from '@/app-layer/schemas/crm/marketing.schemas';

/**
 * Test-send the campaign's current message in one language (P09.2): rendered
 * for the example person and handed to the simulated sink, addressed to the
 * marketer. Nothing reaches a mailbox. `revisionId`, when given, is the
 * revision read (409 `CRM_CAMPAIGN_REVISION_CHANGED` otherwise). One command
 * id (`commandId`, or the `Idempotency-Key` header).
 *
 * 201 with the test send and the rendered message; 200 for the same command
 * again; 409 `CRM_CAMPAIGN_COMMAND_REUSED` for the id with anything changed.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, campaignId: string }>('crm.campaigns_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmCampaignTestSendBody);
        const commandId = body.commandId ?? req.headers.get('idempotency-key') ?? undefined;
        if (!commandId) {
            throw badRequest('Send a command id, in the body or the Idempotency-Key header.', { reason: 'CRM_COMMAND_ID_REQUIRED' });
        }
        const result = await sendCrmCampaignTest(ctx, params.campaignId, { ...body, commandId });
        return jsonResponse(result, { status: result.replayed ? 200 : 201 });
    }),
);
