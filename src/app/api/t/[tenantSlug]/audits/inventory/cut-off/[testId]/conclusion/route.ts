import { NextRequest } from 'next/server';
import { concludeCutoffTest } from '@/app-layer/usecases/audit-inventory-cutoff';
import { ConcludeInventoryCountSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; testId: string };

/** Conclude about the test, on what it said when it was read. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { testId } = await params;
        const body = await parseJsonBody(req, ConcludeInventoryCountSchema);
        return jsonResponse(await concludeCutoffTest(ctx, testId, body), { status: 201 });
    }),
);
