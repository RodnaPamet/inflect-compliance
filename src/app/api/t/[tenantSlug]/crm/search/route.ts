import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { searchCrm } from '@/app-layer/usecases/crm/search';
import { CrmSearchQuery } from '@/app-layer/schemas/crm/seller.schemas';

/**
 * CRM search: one query over the accounts, people and leads the caller may
 * see. Names by their key, an address or a number by its hash, a company
 * number exactly. A hit names the record, never its contact detail.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.view', async (req: NextRequest, _routeArgs, ctx) => {
        const query = CrmSearchQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await searchCrm(ctx, query.q, { perType: query.perType }));
    }),
);
