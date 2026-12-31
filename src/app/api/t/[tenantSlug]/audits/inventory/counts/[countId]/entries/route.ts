import { NextRequest } from 'next/server';
import { recordInventoryEntry } from '@/app-layer/usecases/audit-inventory-counting';
import { RecordInventoryEntrySchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';
import { requirePermission } from '@/lib/security/permission-middleware';
import { INVENTORY_COUNT_ENTRY_LIMIT } from '@/lib/security/rate-limit';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; countId: string };

/** Record what was counted of a line, or what happened to it (Infleqt Audit 7b). Blind, its refusals too. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { countId } = await params;
        const body = await parseJsonBody(req, RecordInventoryEntrySchema);
        return jsonResponse(await recordInventoryEntry(ctx, countId, body), { status: 201 });
    }),
    { rateLimit: { config: INVENTORY_COUNT_ENTRY_LIMIT, scope: 'inventory-count' } },
);
