import { NextRequest } from 'next/server';
import { listInventoryRuns, makeInventoryRun } from '@/app-layer/usecases/audit-inventory-runs';
import { listAgeingRuns, makeAgeingRun } from '@/app-layer/usecases/audit-inventory-ageing';
import { InventoryRunsQuerySchema, MakeAnyInventoryRunSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

/** The calculations over a whole stock list in an audit, and what another can be made with (Infleqt Audit 7c, 7d). */
export const GET = withApiErrorHandling(
    requirePermission('audits.view', async (req: NextRequest, _routeArgs, ctx) => {
        const query = InventoryRunsQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse(query.procedure === 'AGEING' ? await listAgeingRuns(ctx, query.auditId) : await listInventoryRuns(ctx, query));
    }),
);

/** Compare a stock list with prices, with purchase costs and with itself, or age it. */
export const POST = withApiErrorHandling(
    requirePermission('audits.fieldwork', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, MakeAnyInventoryRunSchema);
        return jsonResponse(body.procedure === 'AGEING' ? await makeAgeingRun(ctx, body) : await makeInventoryRun(ctx, body), { status: 201 });
    }),
);
