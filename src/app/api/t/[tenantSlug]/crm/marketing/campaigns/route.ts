import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { createCrmCampaign, listCrmCampaigns } from '@/app-layer/usecases/crm/marketing-campaigns';
import { CrmCampaignCreateBody, CrmCampaignListQuery } from '@/app-layer/schemas/crm/marketing.schemas';

/** The workspace's campaigns, newest change first (P09.1); `status=ARCHIVED` for archived ones, `listId` for one list's. */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.campaigns_manage', async (req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listCrmCampaigns(ctx, CrmCampaignListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);

/** Draft a campaign for a list, optionally narrowed by one of its segments. It takes the list's purpose and channel. */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.campaigns_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmCampaignCreateBody);
        return jsonResponse(await createCrmCampaign(ctx, body), { status: 201 });
    }),
);
