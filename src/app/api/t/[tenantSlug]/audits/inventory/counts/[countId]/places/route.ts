import { NextRequest } from 'next/server';
import { recordInventoryPlace } from '@/app-layer/usecases/audit-inventory-counting';
import { RecordInventoryPlaceSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; countId: string };

/** Record what is known of a place: the last documents, who counted, the memo (Infleqt Audit 7b). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { countId } = await params;
        const body = await parseJsonBody(req, RecordInventoryPlaceSchema);
        return jsonResponse(await recordInventoryPlace(ctx, countId, body), { status: 201 });
    }),
);
