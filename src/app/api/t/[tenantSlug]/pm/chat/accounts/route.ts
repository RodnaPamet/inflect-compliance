/**
 * The caller's own linked Slack accounts, one for each Slack workspace connected here.
 *
 * (Islestone module A38b; Islestone's `account/chat` route, same licensor.)
 * Under `pm_work_items.view`, keyed off the caller, a signed-in person. A 404
 * while Slack is closed on the deployment.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { whenSlackOpen } from '@/lib/pm/chat/http';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getMyChatAccounts } from '@/app-layer/usecases/pm/chat-identity';

export const GET = withApiErrorHandling(
    whenSlackOpen(
        requirePermission<{ tenantSlug: string }>('pm_work_items.view', async (_req: NextRequest, _args, ctx) => {
            return jsonResponse(await getMyChatAccounts(ctx));
        }),
    ),
);
