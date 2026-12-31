import { NextRequest } from 'next/server';
import { addInventoryLine } from '@/app-layer/usecases/audit-inventory-counting';
import { AddInventoryLineSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';
import { requirePermission } from '@/lib/security/permission-middleware';
import { INVENTORY_COUNT_ENTRY_LIMIT } from '@/lib/security/rate-limit';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; countId: string };

/** Add a line by hand: picked from the list, or found in the store (Infleqt Audit 7b). Blind. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { countId } = await params;
        const body = await parseJsonBody(req, AddInventoryLineSchema);
        return jsonResponse(await addInventoryLine(ctx, countId, body), { status: 201 });
    }),
    { rateLimit: { config: INVENTORY_COUNT_ENTRY_LIMIT, scope: 'inventory-count' } },
);
