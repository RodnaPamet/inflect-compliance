import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { CrmProductUpdateBody } from '@/app-layer/schemas/crm/quote.schemas';
import { updateCrmProduct } from '@/app-layer/usecases/crm/products';

/** A sales manager edits or retires a catalogue product, naming the version read (P06.1). */
export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, productId: string }>('crm.team_manage', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CrmProductUpdateBody);
        return jsonResponse(await updateCrmProduct(ctx, params.productId, body));
    }),
);
