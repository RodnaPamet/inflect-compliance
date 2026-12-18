import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { previewCrmCampaign } from '@/app-layer/usecases/crm/campaign-revisions';
import { CrmCampaignPreviewQuery } from '@/app-layer/schemas/crm/marketing.schemas';

/**
 * A campaign's message as the example person would receive it (P09.2), in
 * `language` (bg or en): the current revision, or `revisionId`. Nothing is
 * sent. A marketer or an approver reads it; the route admits every CRM reader.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, campaignId: string }>('crm.view', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(
            await previewCrmCampaign(ctx, params.campaignId, CrmCampaignPreviewQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))),
        );
    }),
);
