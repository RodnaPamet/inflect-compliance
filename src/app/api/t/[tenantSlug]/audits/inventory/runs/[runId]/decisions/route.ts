import { NextRequest } from 'next/server';
import { decideInventoryResult } from '@/app-layer/usecases/audit-inventory-run-judgement';
import { DecideInventoryResultSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; runId: string };

/** Decide about one listed item: an error, or how much of it is none and why (Infleqt Audit 7c). It is added to those before it. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { runId } = await params;
        const body = await parseJsonBody(req, DecideInventoryResultSchema);
        return jsonResponse(await decideInventoryResult(ctx, runId, body), { status: 201 });
    }),
);
