import { NextRequest } from 'next/server';
import { listInventoryPlaces } from '@/app-layer/usecases/audit-inventory-counts';
import { InventoryListQuerySchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

/** The places of a stock list, for the form of a draw (Infleqt Audit 7b). */
export const GET = withApiErrorHandling(
    requirePermission('audits.view', async (req: NextRequest, _routeArgs, ctx) => {
        const query = InventoryListQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listInventoryPlaces(ctx, query));
    }),
);
