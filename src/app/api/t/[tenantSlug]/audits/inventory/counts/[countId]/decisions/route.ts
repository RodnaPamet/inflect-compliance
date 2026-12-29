import { NextRequest } from 'next/server';
import { decideInventoryDifference } from '@/app-layer/usecases/audit-inventory-count-results';
import { DecideInventoryDifferenceSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; countId: string };

/** Decide about the difference of one line: an error, or how much of it is none and why (Infleqt Audit 7b-2). Answers with the results as they are then. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { countId } = await params;
        const body = await parseJsonBody(req, DecideInventoryDifferenceSchema);
        return jsonResponse(await decideInventoryDifference(ctx, countId, body), { status: 201 });
    }),
);
