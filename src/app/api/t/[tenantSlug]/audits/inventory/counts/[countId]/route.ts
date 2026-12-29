import { NextRequest } from 'next/server';
import { getInventoryCount, setInventoryCountAside } from '@/app-layer/usecases/audit-inventory-counts';
import { SetInventoryCountAsideSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { parseJsonBody } from '@/lib/validation/route';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';

type Params = { tenantSlug: string; countId: string };

/** A test count and how it was drawn, with the figures of the book. For the desk (Infleqt Audit 7b). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('audits.view', async (_req: NextRequest, { params }, ctx) => {
        const { countId } = await params;
        return jsonResponse(await getInventoryCount(ctx, countId));
    }),
);

/** Set it aside. Nothing else of it is changed. */
export const PATCH = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { countId } = await params;
        const body = await parseJsonBody(req, SetInventoryCountAsideSchema);
        return jsonResponse(await setInventoryCountAside(ctx, countId, body));
    }),
);
