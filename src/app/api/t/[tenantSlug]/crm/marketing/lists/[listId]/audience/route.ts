import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { readCrmListAudience } from '@/app-layer/usecases/crm/marketing-audience';
import { CrmMarketingAudienceQuery } from '@/app-layer/schemas/crm/marketing.schemas';

/**
 * Who the list, narrowed by one of its segments when `segmentId` is named,
 * would reach now (P09.1): counts by reason, and the eligible people a page
 * at a time. Anything not known is excluded; an excluded person is only
 * counted.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, listId: string }>('crm.campaigns_manage', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(
            await readCrmListAudience(ctx, params.listId, CrmMarketingAudienceQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()))),
        );
    }),
);
