/**
 * Remove a Slack channel: automation rules post there no more, and one that still names it fails until it is changed.
 *
 * (Islestone module A38e; Islestone's route of the same purpose, same licensor.)
 * Under `pm_integrations.manage`, a signed-in person's. A 404 while Slack is
 * closed on the deployment.
 */
import type { NextRequest } from 'next/server';

import { removeChatChannel } from '@/app-layer/usecases/pm/chat-channel';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { whenSlackOpen } from '@/lib/pm/chat/http';
import { requirePermission } from '@/lib/security/permission-middleware';

export const DELETE = withApiErrorHandling(
    whenSlackOpen(
        requirePermission<{ tenantSlug: string; channelId: string }>('pm_integrations.manage', async (_req: NextRequest, { params }, ctx) => {
            return jsonResponse(await removeChatChannel(ctx, params.channelId));
        }),
    ),
);
