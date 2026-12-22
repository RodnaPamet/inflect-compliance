/**
 * The workspace's webhooks: list, and make one (its signing secret is answered here, once).
 *
 * (Islestone module A37c; Islestone's route of the same path, same licensor.)
 * Under `pm_integrations.manage`; a change is a signed-in person's.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { createWebhook, listWebhooks } from '@/app-layer/usecases/pm/webhook';
import { CreateWebhookSchema } from '@/app-layer/schemas/pm/webhook.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_integrations.manage', async (_req: NextRequest, _args, ctx) => {
        return jsonResponse(await listWebhooks(ctx));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_integrations.manage', async (req: NextRequest, _args, ctx) => {
        const input = await parseJsonBody(req, CreateWebhookSchema);
        return jsonResponse(await createWebhook(ctx, input), { status: 201, headers: { 'Cache-Control': 'no-store' } });
    }),
);
