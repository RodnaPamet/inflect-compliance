import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { removeCrmListSubscription } from '@/app-layer/usecases/crm/marketing-lists';

/** Take a person off a list (P09.1). The subscription is stamped, never deleted; removing one already removed answers it as it is. */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, subscriptionId: string }>('crm.campaigns_manage', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await removeCrmListSubscription(ctx, params.subscriptionId));
    }),
);
