import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listCrmCampaignRecipients } from '@/app-layer/usecases/crm/campaign-decisions';
import { CrmCampaignRecipientsQuery } from '@/app-layer/schemas/crm/marketing.schemas';

/**
 * A frozen campaign's eligible recipients, in their frozen order, a page at a
 * time (P09.2): a name and a masked address, never the address, and a person
 * made private since is not named. An excluded person is only counted, in the
 * detail. A marketer or an approver reads them; the route admits every CRM
 * reader.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, campaignId: string }>('crm.view', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(
            await listCrmCampaignRecipients(
                ctx,
                params.campaignId,
                CrmCampaignRecipientsQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries())),
            ),
        );
    }),
);
