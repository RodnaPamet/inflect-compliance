import { NextRequest } from 'next/server';
import { listInventoryResults, procedureOfRun } from '@/app-layer/usecases/audit-inventory-runs';
import { listAgeingResults } from '@/app-layer/usecases/audit-inventory-ageing';
import { InventoryResultsQuerySchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; runId: string };

/** The listed items of one outcome, the largest first, a page at a time (Infleqt Audit 7c, 7d). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('audits.view', async (req: NextRequest, { params }, ctx) => {
        const { runId } = await params;
        const query = InventoryResultsQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        return jsonResponse((await procedureOfRun(ctx, runId)) === 'AGEING' ? await listAgeingResults(ctx, runId, query) : await listInventoryResults(ctx, runId, query));
    }),
);
