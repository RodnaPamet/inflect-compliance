import { NextRequest } from 'next/server';
import { listInventoryItems } from '@/app-layer/usecases/audit-inventory';
import { InventoryItemsQuerySchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

/** The items of a stock list, 50 at a time (Infleqt Audit 7a). */
export const GET = withApiErrorHandling(
    requirePermission('audits.view', async (req: NextRequest, _routeArgs, ctx) => {
        const query = InventoryItemsQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listInventoryItems(ctx, query));
    }),
);
