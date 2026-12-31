import { NextRequest } from 'next/server';
import { reviewCutoffTest } from '@/app-layer/usecases/audit-inventory-cutoff';
import { ReviewInventoryCountSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; testId: string };

/** Review the last conclusion, as another person who manages audits. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('audits.manage', async (req: NextRequest, { params }, ctx) => {
        const { testId } = await params;
        const body = await parseJsonBody(req, ReviewInventoryCountSchema);
        return jsonResponse(await reviewCutoffTest(ctx, testId, body), { status: 201 });
    }),
);
