/**
 * Disconnect Slack: the app is taken out of the Slack workspace, then the token and every linked account go.
 *
 * (Islestone module A38b; Islestone's route of the same purpose, same licensor.)
 * Under `pm_integrations.manage`, a signed-in person's. A 404 while Slack is
 * closed on the deployment.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { whenSlackOpen } from '@/lib/pm/chat/http';
import { requirePermission } from '@/lib/security/permission-middleware';
import { disconnectChatConnection } from '@/app-layer/usecases/pm/chat-connection';

export const DELETE = withApiErrorHandling(
    whenSlackOpen(
        requirePermission<{ tenantSlug: string; connectionId: string }>('pm_integrations.manage', async (_req: NextRequest, { params }, ctx) => {
            return jsonResponse(await disconnectChatConnection(ctx, params.connectionId));
        }),
    ),
);
