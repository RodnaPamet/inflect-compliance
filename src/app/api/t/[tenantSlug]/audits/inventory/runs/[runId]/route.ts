import { NextRequest } from 'next/server';
import { getInventoryRun, procedureOfRun, setInventoryRunAside } from '@/app-layer/usecases/audit-inventory-runs';
import { getAgeingRun, setAgeingRunAside } from '@/app-layer/usecases/audit-inventory-ageing';
import { SetInventoryRunAsideSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; runId: string };

/** A calculation: what it was made with, what it found and what was concluded (Infleqt Audit 7c, 7d). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('audits.view', async (_req: NextRequest, { params }, ctx) => {
        const { runId } = await params;
        return jsonResponse((await procedureOfRun(ctx, runId)) === 'AGEING' ? await getAgeingRun(ctx, runId) : await getInventoryRun(ctx, runId));
    }),
);

/** Set it aside. Nothing else of it is changed. */
export const PATCH = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { runId } = await params;
        const body = await parseJsonBody(req, SetInventoryRunAsideSchema);
        return jsonResponse((await procedureOfRun(ctx, runId)) === 'AGEING' ? await setAgeingRunAside(ctx, runId, body) : await setInventoryRunAside(ctx, runId, body));
    }),
);
