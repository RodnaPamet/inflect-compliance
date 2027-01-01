import { NextRequest } from 'next/server';
import { listInventoryRuns, makeInventoryRun } from '@/app-layer/usecases/audit-inventory-runs';
import { listAgeingRuns, makeAgeingRun } from '@/app-layer/usecases/audit-inventory-ageing';
import { listComparisonRuns, makeComparisonRun } from '@/app-layer/usecases/audit-inventory-comparison';
import { listMarginRuns, makeMarginRun } from '@/app-layer/usecases/audit-inventory-margin';
import { InventoryRunsQuerySchema, MakeAnyInventoryRunSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

/** The calculations over a whole stock list in an audit, and what another can be made with (Infleqt Audit 7c, 7d, 7e, 8a). */
export const GET = withApiErrorHandling(
    requirePermission('audits.view', async (req: NextRequest, _routeArgs, ctx) => {
        const query = InventoryRunsQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        switch (query.procedure) {
            case 'AGEING':
                return jsonResponse(await listAgeingRuns(ctx, query.auditId));
            case 'COUNT_COMPARISON':
                return jsonResponse(await listComparisonRuns(ctx, query.auditId));
            case 'MARGIN':
                return jsonResponse(await listMarginRuns(ctx, query.auditId));
            default:
                return jsonResponse(await listInventoryRuns(ctx, query));
        }
    }),
);

/** Compare a stock list with prices, with purchase costs and with itself, age it, bring a count on another day to it, or work out the margin of sales. */
export const POST = withApiErrorHandling(
    requirePermission('audits.fieldwork', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, MakeAnyInventoryRunSchema);
        switch (body.procedure) {
            case 'AGEING':
                return jsonResponse(await makeAgeingRun(ctx, body), { status: 201 });
            case 'COUNT_COMPARISON':
                return jsonResponse(await makeComparisonRun(ctx, body), { status: 201 });
            case 'MARGIN':
                return jsonResponse(await makeMarginRun(ctx, body), { status: 201 });
            default:
                return jsonResponse(await makeInventoryRun(ctx, body), { status: 201 });
        }
    }),
);
