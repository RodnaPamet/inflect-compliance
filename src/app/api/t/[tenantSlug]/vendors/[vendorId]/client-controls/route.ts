import { NextRequest } from 'next/server';
import { getTenantCtx } from '@/app-layer/context';
import { listVendorClientControls, addVendorClientControl } from '@/app-layer/usecases/vendor-client-controls';
import { CreateVendorClientControlSchema } from '@/lib/schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';

/**
 * A vendor's client-side controls (#6017, ISA 402): the controls its SOC 1 or
 * SOC 2 report says the client must operate, each linkable to one of the
 * tenant's own controls.
 *
 * GET is gated in the usecase (`vendors.view`), as the vendor's documents are.
 * POST is gated here as well (`vendors.edit`), so a refusal writes the
 * `AUTHZ_DENIED` row; the usecase asks the same key for non-HTTP callers.
 */
type Params = { tenantSlug: string; vendorId: string };

export const GET = withApiErrorHandling(async (req: NextRequest, { params: paramsPromise }: { params: Promise<Params> }) => {
    const params = await paramsPromise;
    const ctx = await getTenantCtx(params, req);
    return jsonResponse(await listVendorClientControls(ctx, params.vendorId));
});

export const POST = withApiErrorHandling(
    requirePermission<Params>('vendors.edit', async (req: NextRequest, { params }, ctx) => {
        const body = await parseJsonBody(req, CreateVendorClientControlSchema);
        const row = await addVendorClientControl(ctx, params.vendorId, body);
        return jsonResponse(row, { status: 201 });
    }),
);
