import { NextRequest } from 'next/server';
import { getInventoryRun, procedureOfRun, setInventoryRunAside } from '@/app-layer/usecases/audit-inventory-runs';
import { getAgeingRun, setAgeingRunAside } from '@/app-layer/usecases/audit-inventory-ageing';
import { getComparisonRun, setComparisonRunAside } from '@/app-layer/usecases/audit-inventory-comparison';
import { getMarginRun, setMarginRunAside } from '@/app-layer/usecases/audit-inventory-margin';
import { SetInventoryRunAsideSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; runId: string };

/** A calculation: what it was made with, what it found and what was concluded (Infleqt Audit 7c, 7d, 7e, 8a). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('audits.view', async (_req: NextRequest, { params }, ctx) => {
        const { runId } = await params;
        switch (await procedureOfRun(ctx, runId)) {
            case 'AGEING':
                return jsonResponse(await getAgeingRun(ctx, runId));
            case 'COUNT_COMPARISON':
                return jsonResponse(await getComparisonRun(ctx, runId));
            case 'MARGIN':
                return jsonResponse(await getMarginRun(ctx, runId));
            default:
                return jsonResponse(await getInventoryRun(ctx, runId));
        }
    }),
);

/** Set it aside. Nothing else of it is changed. */
export const PATCH = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { runId } = await params;
        const body = await parseJsonBody(req, SetInventoryRunAsideSchema);
        switch (await procedureOfRun(ctx, runId)) {
            case 'AGEING':
                return jsonResponse(await setAgeingRunAside(ctx, runId, body));
            case 'COUNT_COMPARISON':
                return jsonResponse(await setComparisonRunAside(ctx, runId, body));
            case 'MARGIN':
                return jsonResponse(await setMarginRunAside(ctx, runId, body));
            default:
                return jsonResponse(await setInventoryRunAside(ctx, runId, body));
        }
    }),
);
