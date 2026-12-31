import { NextRequest } from 'next/server';
import { getInventoryFacets } from '@/app-layer/usecases/audit-inventory';
import { InventoryListQuerySchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

/** How many items a stock list has, and what each filter finds (Infleqt Audit 7a). */
export const GET = withApiErrorHandling(
    requirePermission('audits.view', async (req: NextRequest, _routeArgs, ctx) => {
        const query = InventoryListQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await getInventoryFacets(ctx, query));
    }),
);
