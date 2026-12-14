import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { CrmProductCreateBody } from '@/app-layer/schemas/crm/quote.schemas';
import { createCrmProduct } from '@/app-layer/usecases/crm/products';

/** A sales manager adds a catalogue product (P06.1). */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.team_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmProductCreateBody);
        return jsonResponse(await createCrmProduct(ctx, body), { status: 201 });
    }),
);
