import { NextRequest } from 'next/server';
import { reviewInventoryCount } from '@/app-layer/usecases/audit-inventory-count-results';
import { ReviewInventoryCountSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; countId: string };

/** Review the last conclusion, as another person than the one who gave it (Infleqt Audit 7b-2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('audits.manage', async (req: NextRequest, { params }, ctx) => {
        const { countId } = await params;
        const body = await parseJsonBody(req, ReviewInventoryCountSchema);
        return jsonResponse(await reviewInventoryCount(ctx, countId, body), { status: 201 });
    }),
);
