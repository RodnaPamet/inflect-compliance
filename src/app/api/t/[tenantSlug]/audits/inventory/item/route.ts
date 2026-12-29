import { NextRequest } from 'next/server';
import { getInventoryItem } from '@/app-layer/usecases/audit-inventory';
import { InventoryItemQuerySchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

/** One item of a stock list: its rows, and what the audit's other data says of it (Infleqt Audit 7a). Its code is a query value, because it can hold a slash. */
export const GET = withApiErrorHandling(
    requirePermission('audits.view', async (req: NextRequest, _routeArgs, ctx) => {
        const query = InventoryItemQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await getInventoryItem(ctx, query));
    }),
);
