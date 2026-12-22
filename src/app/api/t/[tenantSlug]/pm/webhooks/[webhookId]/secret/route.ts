/**
 * "Replace secret": a new signing secret, answered once; the old one signs 24 hours more.
 *
 * (Islestone module A37c; Islestone's route of the same path, same licensor.)
 * Under `pm_integrations.manage`; a change is a signed-in person's.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { replaceWebhookSecret } from '@/app-layer/usecases/pm/webhook';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; webhookId: string }>('pm_integrations.manage', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await replaceWebhookSecret(ctx, params.webhookId), { headers: { 'Cache-Control': 'no-store' } });
    }),
);
