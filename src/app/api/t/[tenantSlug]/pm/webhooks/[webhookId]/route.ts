/**
 * One webhook with its whole URL: read, change (`If-Match` names the version), delete.
 *
 * (Islestone module A37c; Islestone's route of the same path, same licensor.)
 * Under `pm_integrations.manage`; a change is a signed-in person's.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { requirePermission } from '@/lib/security/permission-middleware';
import { deleteWebhook, getWebhook, updateWebhook } from '@/app-layer/usecases/pm/webhook';
import { UpdateWebhookSchema } from '@/app-layer/schemas/pm/webhook.schemas';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { tenantSlug: string; webhookId: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('pm_integrations.manage', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getWebhook(ctx, params.webhookId));
    }),
);

export const PATCH = withApiErrorHandling(
    requirePermission<Params>('pm_integrations.manage', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, UpdateWebhookSchema);
        return jsonResponse(await updateWebhook(ctx, params.webhookId, input, expectedVersionFrom(req)));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<Params>('pm_integrations.manage', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await deleteWebhook(ctx, params.webhookId));
    }),
);
