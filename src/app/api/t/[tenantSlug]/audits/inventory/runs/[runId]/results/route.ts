import { NextRequest } from 'next/server';
import { listInventoryResults, procedureOfRun } from '@/app-layer/usecases/audit-inventory-runs';
import { listAgeingResults } from '@/app-layer/usecases/audit-inventory-ageing';
import { listComparisonResults } from '@/app-layer/usecases/audit-inventory-comparison';
import { listMarginResults } from '@/app-layer/usecases/audit-inventory-margin';
import { InventoryResultsQuerySchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { badRequest } from '@/lib/errors/types';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; runId: string };

/** The listed items of one outcome, the largest first, a page at a time (Infleqt Audit 7c, 7d, 7e, 8a; a margin's by product group, 8c). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('audits.view', async (req: NextRequest, { params }, ctx) => {
        const { runId } = await params;
        const query = InventoryResultsQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        const procedure = await procedureOfRun(ctx, runId);
        if (query.group !== undefined && procedure !== 'MARGIN') throw badRequest('Only a margin lists its products by product group.', { reason: 'GROUP_NOT_LISTED' });
        switch (procedure) {
            case 'AGEING':
                return jsonResponse(await listAgeingResults(ctx, runId, query));
            case 'COUNT_COMPARISON':
                return jsonResponse(await listComparisonResults(ctx, runId, query));
            case 'MARGIN':
                return jsonResponse(await listMarginResults(ctx, runId, query));
            default:
                return jsonResponse(await listInventoryResults(ctx, runId, query));
        }
    }),
);
