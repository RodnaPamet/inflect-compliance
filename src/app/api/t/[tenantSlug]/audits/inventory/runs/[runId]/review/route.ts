import { NextRequest } from 'next/server';
import { reviewAgeingRun, reviewInventoryRun } from '@/app-layer/usecases/audit-inventory-run-judgement';
import { procedureOfRun } from '@/app-layer/usecases/audit-inventory-runs';
import { ReviewInventoryCountSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; runId: string };

/** Review the last conclusion, as another person who manages audits (Infleqt Audit 7c, 7d). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('audits.manage', async (req: NextRequest, { params }, ctx) => {
        const { runId } = await params;
        const body = await parseJsonBody(req, ReviewInventoryCountSchema);
        return jsonResponse((await procedureOfRun(ctx, runId)) === 'AGEING' ? await reviewAgeingRun(ctx, runId, body) : await reviewInventoryRun(ctx, runId, body), { status: 201 });
    }),
);
