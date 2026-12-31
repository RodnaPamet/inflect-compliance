/**
 * Where Slack returns after a member signed in with Slack to link their account
 * (Islestone module A38b; Islestone's `identity-callback` route, sub-phase 5.4a,
 * same licensor; its owner decision 704). The state, its single use, its person
 * and `pm_work_items.view` are checked by `answerSlackCallback`; the ID token is
 * then verified and the link stored. Back to the member's linked accounts with
 * an outcome; a 404 while Slack is closed.
 */
import type { NextRequest } from 'next/server';

import { completeSlackLink } from '@/app-layer/usecases/pm/chat-identity';
import { withApiErrorHandling } from '@/lib/errors/api';
import { answerSlackCallback } from '@/lib/pm/chat/callback';
import { slackRedirectUri, whenSlackOpen } from '@/lib/pm/chat/http';
import { CHAT_LINK_STATE_COOKIE, SLACK_IDENTITY_CALLBACK_PATH } from '@/lib/pm/chat/oauth-state';

export const GET = withApiErrorHandling(
    whenSlackOpen((req: NextRequest) =>
        answerSlackCallback(req, {
            purpose: 'link',
            cookieName: CHAT_LINK_STATE_COOKIE,
            permission: 'pm_work_items.view',
            page: (slug) => `/t/${slug}/pm/inbox/linked-accounts`,
            complete: (ctx, request, code, sealed) => completeSlackLink(ctx, { code, oidcNonce: sealed.oidcNonce ?? '', redirectUri: slackRedirectUri(request, SLACK_IDENTITY_CALLBACK_PATH) }),
        }),
    ),
);
