/**
 * The create form's project choices past the first hundred, as the person types
 * (Islestone module A38c; Islestone's `chat/slack/options` route, sub-phase 5.4a,
 * same licensor).
 *
 * Public at the edge (`PUBLIC_API_REGEXES`): `acceptSlackRequest` is the
 * credential check, Slack's signature over the raw body, before anything is
 * parsed. The usecase then answers the projects of the member who linked that
 * Slack user.
 */
import type { NextRequest } from 'next/server';

import { loadProjectChoices } from '@/app-layer/usecases/pm/chat-create';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { acceptSlackRequest } from '@/lib/pm/chat/http';
import { parseOptionsLoad } from '@/lib/pm/chat/slack/interactions';

export const POST = withApiErrorHandling(
    async (req: NextRequest) => {
        const admitted = await acceptSlackRequest(req, 'form');
        if (admitted.answer) return admitted.answer;
        const load = parseOptionsLoad(admitted.payload);
        return jsonResponse(load ? await loadProjectChoices(load) : { options: [] });
    },
    // The gate applies the receiver's own budget; the shared one is 60 a minute per address.
    { rateLimit: false },
);
