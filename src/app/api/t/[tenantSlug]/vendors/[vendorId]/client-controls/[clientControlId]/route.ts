import { NextRequest } from 'next/server';
import { updateVendorClientControl, removeVendorClientControl } from '@/app-layer/usecases/vendor-client-controls';
import { UpdateVendorClientControlSchema } from '@/lib/schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';

/**
 * One client-side control of a vendor (#6017). Both verbs take `vendors.edit`
 * at the route, so a refusal is audited as `AUTHZ_DENIED`, and the usecase
 * resolves the row under the vendor the URL names: a row of vendor A is not
 * reachable at /vendors/B/client-controls/{id}.
 */
type Params = { tenantSlug: string; vendorId: string; clientControlId: string };

export const PATCH = withApiErrorHandling(
    requirePermission<Params>('vendors.edit', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, UpdateVendorClientControlSchema);
        return jsonResponse(await updateVendorClientControl(ctx, params.vendorId, params.clientControlId, body));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<Params>('vendors.edit', async (_req, { params }, ctx) => {
        await removeVendorClientControl(ctx, params.vendorId, params.clientControlId);
        return jsonResponse({ deleted: true });
    }),
);
