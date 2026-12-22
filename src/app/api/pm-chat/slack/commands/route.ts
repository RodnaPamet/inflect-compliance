/**
 * `/islestone` in Slack (Islestone module A38c; Islestone's `chat/slack/commands`
 * route, sub-phase 5.4a, same licensor): answered inline with words to the person
 * alone, or with nothing when it opened the form.
 *
 * Public at the edge (`PUBLIC_API_REGEXES`): `acceptSlackRequest` is the
 * credential check, Slack's signature over the raw body, before anything is
 * parsed. The usecase then acts as the member who linked that Slack user.
 */
import type { NextRequest } from 'next/server';

import { answerSlashCommand } from '@/app-layer/usecases/pm/chat-create';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { acceptSlackRequest } from '@/lib/pm/chat/http';
import { parseSlashCommand } from '@/lib/pm/chat/slack/interactions';

export const POST = withApiErrorHandling(
    async (req: NextRequest) => {
        const admitted = await acceptSlackRequest(req, 'form');
        if (admitted.answer) return admitted.answer;
        const command = parseSlashCommand(admitted.payload);
        const answer = command && (await answerSlashCommand(command));
        return answer ? jsonResponse(answer) : new Response(null, { status: 200 });
    },
    // The gate applies the receiver's own budget; the shared one is 60 a minute per address.
    { rateLimit: false },
);
