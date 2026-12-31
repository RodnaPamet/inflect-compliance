/**
 * "Send again" for every failed delivery of a window.
 *
 * (Islestone module A37c; Islestone's route of the same path, same licensor.)
 * Under `pm_integrations.manage`; a change is a signed-in person's.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { sendFailedDeliveriesAgain } from '@/app-layer/usecases/pm/webhook';
import { SendAgainFailedSchema } from '@/app-layer/schemas/pm/webhook.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; webhookId: string }>('pm_integrations.manage', async (req: NextRequest, { params }, ctx) => {
        const window = await parseJsonBody(req, SendAgainFailedSchema);
        return jsonResponse(await sendFailedDeliveriesAgain(ctx, params.webhookId, window), { status: 202 });
    }),
);
