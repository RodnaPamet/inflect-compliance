/**
 * One delivery with its attempts and the body that was sent.
 *
 * (Islestone module A37c; Islestone's route of the same path, same licensor.)
 * Under `pm_integrations.manage`; a change is a signed-in person's.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getWebhookDelivery } from '@/app-layer/usecases/pm/webhook';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; deliveryId: string }>('pm_integrations.manage', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getWebhookDelivery(ctx, params.deliveryId));
    }),
);
