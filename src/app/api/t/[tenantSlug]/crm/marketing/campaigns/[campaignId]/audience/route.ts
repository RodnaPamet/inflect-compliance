import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { readCrmCampaignAudience } from '@/app-layer/usecases/crm/marketing-audience';
import { CrmCampaignAudienceQuery } from '@/app-layer/schemas/crm/marketing.schemas';

/**
 * Who the campaign would reach now (P09.1): its list narrowed by its segment,
 * decided from the consent and suppression facts as they stand. Counts by reason,
 * and the eligible people a page at a time; an excluded person is only
 * counted and a private person never named.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, campaignId: string }>('crm.campaigns_manage', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(
            await readCrmCampaignAudience(ctx, params.campaignId, CrmCampaignAudienceQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))),
        );
    }),
);
