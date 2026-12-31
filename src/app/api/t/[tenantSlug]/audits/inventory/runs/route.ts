import { NextRequest } from 'next/server';
import { listInventoryRuns, makeInventoryRun } from '@/app-layer/usecases/audit-inventory-runs';
import { listAgeingRuns, makeAgeingRun } from '@/app-layer/usecases/audit-inventory-ageing';
import { listComparisonRuns, makeComparisonRun } from '@/app-layer/usecases/audit-inventory-comparison';
import { InventoryRunsQuerySchema, MakeAnyInventoryRunSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

/** The calculations over a whole stock list in an audit, and what another can be made with (Infleqt Audit 7c, 7d, 7e). */
export const GET = withApiErrorHandling(
    requirePermission('audits.view', async (req: NextRequest, _routeArgs, ctx) => {
        const query = InventoryRunsQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        switch (query.procedure) {
            case 'AGEING':
                return jsonResponse(await listAgeingRuns(ctx, query.auditId));
            case 'COUNT_COMPARISON':
                return jsonResponse(await listComparisonRuns(ctx, query.auditId));
            default:
                return jsonResponse(await listInventoryRuns(ctx, query));
        }
    }),
);

/** Compare a stock list with prices, with purchase costs and with itself, age it, or bring a count on another day to it. */
export const POST = withApiErrorHandling(
    requirePermission('audits.fieldwork', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, MakeAnyInventoryRunSchema);
        switch (body.procedure) {
            case 'AGEING':
                return jsonResponse(await makeAgeingRun(ctx, body), { status: 201 });
            case 'COUNT_COMPARISON':
                return jsonResponse(await makeComparisonRun(ctx, body), { status: 201 });
            default:
                return jsonResponse(await makeInventoryRun(ctx, body), { status: 201 });
        }
    }),
);
