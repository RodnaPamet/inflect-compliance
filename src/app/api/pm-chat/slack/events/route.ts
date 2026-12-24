/**
 * Where Slack delivers its events (Islestone module A38b; Islestone's
 * `chat/slack/events` route, sub-phase 5.4a, same licensor): `url_verification`
 * is answered with its challenge, the app taken out of a Slack workspace, its
 * token revoked and a posted link to a work item (A38c) are queued, and anything
 * else is answered 200 and dropped, so Slack does not repeat it.
 *
 * Public at the edge (`PUBLIC_API_REGEXES`): `acceptSlackRequest` is the
 * credential check, Slack's signature over the raw body, before anything is
 * parsed. The answer never says whether a Slack workspace is known here.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { env } from '@/env';
import { withApiErrorHandling } from '@/lib/errors/api';
import { acceptSlackRequest } from '@/lib/pm/chat/http';
import { parseSlackEvent } from '@/lib/pm/chat/slack/events';
import { receiveSlackEvent } from '@/app-layer/usecases/pm/chat-events';

export const POST = withApiErrorHandling(
    async (req: NextRequest) => {
        const admitted = await acceptSlackRequest(req);
        if (admitted.answer) return admitted.answer;
        const event = parseSlackEvent(admitted.payload, env.PM_SLACK_APP_ID);
        if (event.kind === 'url_verification') return jsonResponse({ challenge: event.challenge });
        if (event.kind !== 'ignored') await receiveSlackEvent(event);
        return jsonResponse({ ok: true });
    },
    // The gate applies the receiver's own budget; the shared one is 60 a minute per address.
    { rateLimit: false },
);
