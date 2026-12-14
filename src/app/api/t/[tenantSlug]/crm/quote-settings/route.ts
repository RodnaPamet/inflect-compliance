import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { getCrmQuoteSettings } from '@/app-layer/usecases/crm/quote-settings';

/** The seller every quote names and the defaults a revision starts from (P06.1). Changing them is the admin section's. */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.view', async (_req: NextRequest, _routeArgs, ctx) => {
        return jsonResponse(await getCrmQuoteSettings(ctx));
    }),
);
