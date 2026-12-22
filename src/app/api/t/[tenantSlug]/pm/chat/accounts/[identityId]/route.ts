/**
 * Unlink a Slack account: the caller's own, or another member's for whoever manages integrations.
 *
 * (Islestone module A38b; Islestone's route of the same purpose, same licensor.)
 * Under `pm_work_items.view`; the usecase asks `pm_integrations.manage` for
 * another member's, a refusal audited. A 404 while Slack is closed on the
 * deployment.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { whenSlackOpen } from '@/lib/pm/chat/http';
import { requirePermission } from '@/lib/security/permission-middleware';
import { unlinkChatAccount } from '@/app-layer/usecases/pm/chat-identity';

export const DELETE = withApiErrorHandling(
    whenSlackOpen(
        requirePermission<{ tenantSlug: string; identityId: string }>('pm_work_items.view', async (_req: NextRequest, { params }, ctx) => {
            return jsonResponse(await unlinkChatAccount(ctx, params.identityId));
        }),
    ),
);
