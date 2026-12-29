import { NextRequest } from 'next/server';
import { listInventoryCounts, startInventoryCount } from '@/app-layer/usecases/audit-inventory-counts';
import { InventoryAuditQuerySchema, StartInventoryCountSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

/** The test counts of an audit (Infleqt Audit 7b). */
export const GET = withApiErrorHandling(
    requirePermission('audits.view', async (req: NextRequest, _routeArgs, ctx) => {
        const query = InventoryAuditQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(await listInventoryCounts(ctx, query));
    }),
);

/** Draw a test count from a stock list, or begin one without a list. */
export const POST = withApiErrorHandling(
    requirePermission('audits.fieldwork', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, StartInventoryCountSchema);
        return jsonResponse(await startInventoryCount(ctx, body), { status: 201 });
    }),
);
