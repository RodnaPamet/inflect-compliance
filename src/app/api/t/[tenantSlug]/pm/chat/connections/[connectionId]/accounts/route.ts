/**
 * The members who linked their account to a Slack connection, a page at a time.
 *
 * (Islestone module A38b; Islestone's route of the same purpose, same licensor.)
 * Under `pm_integrations.manage`; names are the members' own here, never
 * Slack's. A 404 while Slack is closed on the deployment.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { whenSlackOpen } from '@/lib/pm/chat/http';
import { requirePermission } from '@/lib/security/permission-middleware';
import { listChatConnectionAccounts } from '@/app-layer/usecases/pm/chat-connection';

export const GET = withApiErrorHandling(
    whenSlackOpen(
        requirePermission<{ tenantSlug: string; connectionId: string }>('pm_integrations.manage', async (req: NextRequest, { params }, ctx) => {
            return jsonResponse(await listChatConnectionAccounts(ctx, params.connectionId, req.nextUrl.searchParams.get('cursor') ?? undefined));
        }),
    ),
);
