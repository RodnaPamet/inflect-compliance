import { NextRequest } from 'next/server';
import { concludeAgeingRun, concludeComparisonRun, concludeInventoryRun, concludeMarginRun } from '@/app-layer/usecases/audit-inventory-run-judgement';
import { procedureOfRun } from '@/app-layer/usecases/audit-inventory-runs';
import { ConcludeInventoryCountSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; runId: string };

/** Conclude about a calculation in words (Infleqt Audit 7c, 7d, 7e, 8b). Refused when anything was recorded since it was read. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { runId } = await params;
        const body = await parseJsonBody(req, ConcludeInventoryCountSchema);
        switch (await procedureOfRun(ctx, runId)) {
            case 'AGEING':
                return jsonResponse(await concludeAgeingRun(ctx, runId, body), { status: 201 });
            case 'COUNT_COMPARISON':
                return jsonResponse(await concludeComparisonRun(ctx, runId, body), { status: 201 });
            case 'MARGIN':
                return jsonResponse(await concludeMarginRun(ctx, runId, body), { status: 201 });
            default:
                return jsonResponse(await concludeInventoryRun(ctx, runId, body), { status: 201 });
        }
    }),
);
