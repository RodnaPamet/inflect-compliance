import { NextRequest } from 'next/server';
import { concludeInventoryRun } from '@/app-layer/usecases/audit-inventory-run-judgement';
import { ConcludeInventoryCountSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; runId: string };

/** Conclude about a calculation in words (Infleqt Audit 7c). Refused when anything was recorded since it was read. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { runId } = await params;
        const body = await parseJsonBody(req, ConcludeInventoryCountSchema);
        return jsonResponse(await concludeInventoryRun(ctx, runId, body), { status: 201 });
    }),
);
