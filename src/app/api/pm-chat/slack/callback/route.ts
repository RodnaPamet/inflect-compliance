/**
 * Where Slack returns after the app was installed (Islestone module A38b;
 * Islestone's `integrations/chat/slack/callback` route, sub-phase 5.4a, same
 * licensor; its owner decisions 701 and 703). The state, its single use, its
 * person and `pm_integrations.manage` are checked by `answerSlackCallback`; the
 * code is then exchanged and the connection stored. Back to the workspace's
 * Slack settings with an outcome; a 404 while Slack is closed.
 */
import type { NextRequest } from 'next/server';

import { completeSlackConnect } from '@/app-layer/usecases/pm/chat-connection';
import { withApiErrorHandling } from '@/lib/errors/api';
import { answerSlackCallback } from '@/lib/pm/chat/callback';
import { slackRedirectUri, whenSlackOpen } from '@/lib/pm/chat/http';
import { CHAT_CONNECT_STATE_COOKIE, SLACK_INSTALL_CALLBACK_PATH } from '@/lib/pm/chat/oauth-state';

export const GET = withApiErrorHandling(
    whenSlackOpen((req: NextRequest) =>
        answerSlackCallback(req, {
            purpose: 'connect',
            cookieName: CHAT_CONNECT_STATE_COOKIE,
            permission: 'pm_integrations.manage',
            page: (slug) => `/t/${slug}/admin/pm/chat`,
            complete: (ctx, request, code) => completeSlackConnect(ctx, { code, redirectUri: slackRedirectUri(request, SLACK_INSTALL_CALLBACK_PATH) }),
        }),
    ),
);
