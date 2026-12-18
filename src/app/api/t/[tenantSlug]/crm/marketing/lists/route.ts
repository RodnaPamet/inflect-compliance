import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { createCrmMarketingList, listCrmMarketingLists } from '@/app-layer/usecases/crm/marketing-lists';
import { CrmMarketingListCreateBody, CrmMarketingListListQuery } from '@/app-layer/schemas/crm/marketing.schemas';

/** The workspace's marketing lists (P09.1), newest change first; `status=ARCHIVED` for archived ones. A marketer's, in person. */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.campaigns_manage', async (req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await listCrmMarketingLists(ctx, CrmMarketingListListQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))));
    }),
);

/** Make a list for one consent purpose, on e-mail (400 `CRM_CAMPAIGN_CHANNEL` otherwise). */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.campaigns_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmMarketingListCreateBody);
        return jsonResponse(await createCrmMarketingList(ctx, body), { status: 201 });
    }),
);
