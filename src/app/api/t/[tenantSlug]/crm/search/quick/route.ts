import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { quickSearchCrm } from '@/app-layer/usecases/crm/search';
import { CrmQuickSearchQuery } from '@/app-layer/schemas/crm/seller.schemas';

/**
 * CRM search as the command palette asks it (`src/lib/search/module-search.ts`):
 * the same records under the same rules as `GET /crm/search`, in the answer
 * every module's palette search gives.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.view', async (req: NextRequest, _routeArgs, ctx) => {
        const query = CrmQuickSearchQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await quickSearchCrm(ctx, query.q));
    }),
);
