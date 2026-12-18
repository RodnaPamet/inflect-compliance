import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { parseJsonBody } from '@/lib/validation/route';
import { checkCrmSuppression } from '@/app-layer/usecases/crm/marketing-suppressions';
import { CrmSuppressionCheckBody } from '@/app-layer/schemas/crm/marketing.schemas';

/** Whether an address is suppressed now, and by which fact (P09.1). The address is in the body, never the URL. */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('crm.view', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, CrmSuppressionCheckBody);
        return jsonResponse(await checkCrmSuppression(ctx, body));
    }),
);
