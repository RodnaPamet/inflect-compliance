import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { jsonResponse } from '@/lib/api-response';
import { CrmQuoteSettingsBody } from '@/app-layer/schemas/crm/quote.schemas';
import { updateCrmQuoteSettings } from '@/app-layer/usecases/crm/quote-settings';

/** A sales manager sets the seller and the quote defaults, naming the version read (P06.1). */
export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.team_manage', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmQuoteSettingsBody);
        return jsonResponse(await updateCrmQuoteSettings(ctx, body));
    }),
);
