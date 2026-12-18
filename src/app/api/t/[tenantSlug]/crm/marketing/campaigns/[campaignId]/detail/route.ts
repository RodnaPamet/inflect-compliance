import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getCrmCampaignDetail } from '@/app-layer/usecases/crm/campaign-decisions';

/**
 * Everything a campaign's page shows (P09.2): the campaign, its current
 * message, its revisions, its decisions, the current message's test sends,
 * the frozen audience's counts by decision and language, and what the reader
 * may do now (`can`), computed as the usecases decide. A marketer or an
 * approver reads it; the route admits every CRM reader.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, campaignId: string }>('crm.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCrmCampaignDetail(ctx, params.campaignId));
    }),
);
