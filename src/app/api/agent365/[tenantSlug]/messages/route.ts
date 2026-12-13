/**
 * THE WORKSPACE'S AGENT 365 MESSAGING ENDPOINT (Step 6b, #6341).
 *
 *   POST /api/agent365/:tenantSlug/messages
 *   Authorization: Bearer <Bot Framework token>
 *   { "type": "message", "recipient": { "agenticAppId": … }, "from": { "aadObjectId": … }, … }
 *
 * The endpoint registered for the workspace's blueprint, which Microsoft calls
 * when somebody messages one of its agents in Teams or Outlook. One URL per
 * workspace, so the slug finds the workspace and the activity finds the agent.
 *
 * No session stands behind Microsoft, so the handler decides everything and
 * the edge nothing (`MACHINE_CALLER_PREFIXES`, `/api/agent365`). Triaged
 * `PROTOCOL_CREDENTIAL` in
 * `tests/guardrails/api-route-has-some-authorization.test.ts`: the Connector's
 * signed token is verified, for the addressed identity, before anything acts
 * (`handleInboundAgent365Message`). The body is capped while it streams, and
 * the mutation rate limit of `withApiErrorHandling` applies by IP.
 *
 * The answer to Microsoft says only accepted or refused: a refusal's reason is
 * logged as a code, never returned.
 */
import { NextRequest, NextResponse } from 'next/server';

import { withApiErrorHandling } from '@/lib/errors/api';
import { readA2aBody } from '@/lib/agentic/a2a/body';
import { MAX_ACTIVITY_BYTES } from '@/app-layer/integrations/providers/microsoft-agent-365/activity';
import { handleInboundAgent365Message } from '@/app-layer/usecases/agent-365-messages';

export const POST = withApiErrorHandling(
    async (req: NextRequest, { params }: { params: Promise<{ tenantSlug: string }> }) => {
        const { tenantSlug } = await params;
        const read = await readA2aBody(req, MAX_ACTIVITY_BYTES);
        if (!read.ok) return NextResponse.json({ error: 'refused' }, { status: 413 });
        const result = await handleInboundAgent365Message({
            tenantSlug,
            authorization: req.headers.get('authorization'),
            body: read.body,
            requestId: req.headers.get('x-request-id') ?? crypto.randomUUID(),
        });
        if (!result.accepted) return NextResponse.json({ error: 'refused' }, { status: result.malformed ? 400 : 401 });
        return NextResponse.json({ accepted: true }, { status: 200 });
    },
);
