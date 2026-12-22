/**
 * The workspace's Slack connections, and "Connect Slack".
 *
 * (Islestone module A38b; Islestone's `settings/chat` routes, sub-phase 5.4a,
 * same licensor.) Under `pm_integrations.manage`; connecting is a signed-in
 * person's. `POST` answers `{ authorizeUrl }`, which the browser navigates to,
 * and sets the sealed state cookie the callback checks. A 404 while Slack is
 * closed on the deployment.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { chatStateCookieOptions, slackRedirectUri, whenSlackOpen } from '@/lib/pm/chat/http';
import { SLACK_INSTALL_CALLBACK_PATH } from '@/lib/pm/chat/oauth-state';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getChatSettings, startSlackConnect } from '@/app-layer/usecases/pm/chat-connection';

export const GET = withApiErrorHandling(
    whenSlackOpen(
        requirePermission<{ tenantSlug: string }>('pm_integrations.manage', async (_req: NextRequest, _args, ctx) => {
            return jsonResponse(await getChatSettings(ctx));
        }),
    ),
);

export const POST = withApiErrorHandling(
    whenSlackOpen(
        requirePermission<{ tenantSlug: string }>('pm_integrations.manage', async (req: NextRequest, _args, ctx) => {
            const { authorizeUrl, stateCookie } = await startSlackConnect(ctx, slackRedirectUri(req, SLACK_INSTALL_CALLBACK_PATH));
            const res = jsonResponse({ authorizeUrl });
            res.cookies.set(stateCookie.name, stateCookie.value, chatStateCookieOptions());
            return res;
        }),
    ),
);
