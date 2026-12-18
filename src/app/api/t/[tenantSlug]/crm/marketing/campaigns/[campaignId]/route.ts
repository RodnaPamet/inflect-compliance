import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { getCrmCampaign, updateCrmCampaign } from '@/app-layer/usecases/crm/marketing-campaigns';
import { CrmCampaignUpdateBody } from '@/app-layer/schemas/crm/marketing.schemas';

/** One campaign (P09.1), for a marketer or an approver, which the usecase asks (P09.2). */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, campaignId: string }>('crm.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getCrmCampaign(ctx, params.campaignId));
    }),
);

/** Rename a draft, change or clear its segment, or archive it, naming the version read (409 `CRM_STALE_VERSION`). */
export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, campaignId: string }>('crm.campaigns_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmCampaignUpdateBody);
        return jsonResponse(await updateCrmCampaign(ctx, params.campaignId, body));
    }),
);
