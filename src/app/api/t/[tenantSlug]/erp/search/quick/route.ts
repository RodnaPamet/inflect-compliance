import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requireAnyPermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { quickSearchErp } from '@/app-layer/usecases/erp/search';
import { ErpQuickSearchQuery } from '@/app-layer/schemas/erp/search.schemas';

/**
 * ERP's records as the command palette asks for them
 * (`src/lib/search/module-search.ts`). Either desk's key opens it; the usecase
 * answers with the groups of the desks the caller reads.
 */
export const GET = withApiErrorHandling(
    requireAnyPermission<{ tenantSlug: string }>(['erp_inventory.view', 'erp_accounting.view'], async (req: NextRequest, _routeArgs, ctx) => {
        const query = ErpQuickSearchQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await quickSearchErp(ctx, query.q));
    }),
);
