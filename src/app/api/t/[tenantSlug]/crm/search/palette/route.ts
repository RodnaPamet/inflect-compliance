import type { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { searchCrmForPalette } from '@/app-layer/usecases/crm/search';
import { CrmSearchQuery } from '@/app-layer/schemas/crm/seller.schemas';

/**
 * CRM's part of the command palette (`src/lib/search/module-search.ts`): the
 * accounts, people and leads the caller may see, a few of each.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.view', async (req: NextRequest, _routeArgs, ctx) => {
        const { q } = CrmSearchQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await searchCrmForPalette(ctx, q));
    }),
);
