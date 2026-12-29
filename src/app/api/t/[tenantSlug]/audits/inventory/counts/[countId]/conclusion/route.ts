import { NextRequest } from 'next/server';
import { concludeInventoryCount } from '@/app-layer/usecases/audit-inventory-count-results';
import { ConcludeInventoryCountSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; countId: string };

/** Conclude about a test count in words (Infleqt Audit 7b-2). Refused when anything was recorded since the results were read. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { countId } = await params;
        const body = await parseJsonBody(req, ConcludeInventoryCountSchema);
        return jsonResponse(await concludeInventoryCount(ctx, countId, body), { status: 201 });
    }),
);
