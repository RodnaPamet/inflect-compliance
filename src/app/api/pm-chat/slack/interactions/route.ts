/**
 * What a person does in Slack (Islestone module A38c; Islestone's
 * `chat/slack/interactions` route, sub-phase 5.4a, same licensor): "Create work
 * item" on a message's menu opens the form, and its submit creates the item.
 * Answered inline, since Slack waits three seconds; anything else is answered 200
 * and dropped.
 *
 * Public at the edge (`PUBLIC_API_REGEXES`): `acceptSlackRequest` is the
 * credential check, Slack's signature over the raw body, before anything is
 * parsed. The usecase then acts as the member who linked that Slack user.
 */
import type { NextRequest } from 'next/server';

import { openCreateFromMessage, submitCreateForm } from '@/app-layer/usecases/pm/chat-create';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { acceptSlackRequest } from '@/lib/pm/chat/http';
import { parseSlackInteraction } from '@/lib/pm/chat/slack/interactions';

export const POST = withApiErrorHandling(
    async (req: NextRequest) => {
        const admitted = await acceptSlackRequest(req, 'form');
        if (admitted.answer) return admitted.answer;
        const interaction = parseSlackInteraction(admitted.payload);
        if (interaction.kind === 'message_shortcut') await openCreateFromMessage(interaction.payload);
        const answer = interaction.kind === 'view_submission' ? await submitCreateForm(interaction.payload) : null;
        return answer ? jsonResponse(answer) : new Response(null, { status: 200 });
    },
    // The gate applies the receiver's own budget; the shared one is 60 a minute per address.
    { rateLimit: false },
);
