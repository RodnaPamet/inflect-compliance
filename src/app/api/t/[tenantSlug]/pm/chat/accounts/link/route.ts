/**
 * "Link my Slack account": Sign in with Slack, for one of the workspace's connections.
 *
 * (Islestone module A38b; Islestone's route of the same purpose, same licensor.)
 * Under `pm_work_items.view`, for the caller alone. Answers `{ authorizeUrl }`
 * and sets the sealed state cookie the callback checks. A 404 while Slack is
 * closed on the deployment.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { chatStateCookieOptions, slackRedirectUri, whenSlackOpen } from '@/lib/pm/chat/http';
import { SLACK_IDENTITY_CALLBACK_PATH } from '@/lib/pm/chat/oauth-state';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';
import { startSlackLink } from '@/app-layer/usecases/pm/chat-identity';
import { LinkChatAccountSchema } from '@/app-layer/schemas/pm/chat.schemas';

export const POST = withApiErrorHandling(
    whenSlackOpen(
        requirePermission<{ tenantSlug: string }>('pm_work_items.view', async (req: NextRequest, _args, ctx) => {
            const { connectionId } = await parseJsonBody(req, LinkChatAccountSchema);
            const { authorizeUrl, stateCookie } = await startSlackLink(ctx, connectionId, slackRedirectUri(req, SLACK_IDENTITY_CALLBACK_PATH));
            const res = jsonResponse({ authorizeUrl });
            res.cookies.set(stateCookie.name, stateCookie.value, chatStateCookieOptions());
            return res;
        }),
    ),
);
