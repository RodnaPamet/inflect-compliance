/**
 * A webhook's delivery log, newest first, a page at a time.
 *
 * (Islestone module A37c; Islestone's route of the same path, same licensor.)
 * Under `pm_integrations.manage`; a change is a signed-in person's.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { listWebhookDeliveries } from '@/app-layer/usecases/pm/webhook';
import { DeliveryLogQuerySchema } from '@/app-layer/schemas/pm/webhook.schemas';
import { badRequest } from '@/lib/errors/types';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; webhookId: string }>('pm_integrations.manage', async (req: NextRequest, { params }, ctx) => {
        const parsed = DeliveryLogQuerySchema.safeParse(Object.fromEntries(new URL(req.url).searchParams));
        if (!parsed.success) throw badRequest('The query is not valid.', { issues: parsed.error.issues.map((i) => i.path.join('.')) });
        return jsonResponse(await listWebhookDeliveries(ctx, params.webhookId, parsed.data));
    }),
);
