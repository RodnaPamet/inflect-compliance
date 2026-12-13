import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/lib/security/permission-middleware';
import { withApiErrorHandling } from '@/lib/errors/api';
import { badRequest } from '@/lib/errors/types';
import { resolvePublicOrigin } from '@/lib/http/request-origin';
import {
    WORK_IQ_CALLBACK_PATH,
    prepareWorkIqOAuthFlow,
} from '@/app-layer/integrations/providers/microsoft-agent-365/work-iq-flow';
import { startWorkIqToolReview } from '@/app-layer/usecases/agent-365-work-iq-tool-review';

/**
 * Read a Work IQ server's tools with your own Microsoft sign-in (Microsoft
 * Agent 365, Step 5b2).
 *
 * POST `?connectionId=` returns the sign-in URL and binds the flow (PKCE
 * verifier, reviewer, workspace, connection) to the browser in the sealed
 * cookie the 5a callback reads. The callback reads `tools/list` once and keeps
 * only the definitions, for 15 minutes; the External tools page then lists
 * them for pinning.
 *
 * The catalogue's own key; the usecase also asks for a person.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('admin.agent_registry', async (req: NextRequest, { params }, ctx) => {
        const connectionId = req.nextUrl.searchParams.get('connectionId');
        if (!connectionId) throw badRequest('connectionId is required');
        const flow = prepareWorkIqOAuthFlow({
            tenantSlug: params.tenantSlug,
            userId: ctx.userId,
            purpose: 'TOOL_REVIEW',
            connectionId,
        });
        const { authorizeUrl } = await startWorkIqToolReview(ctx, {
            connectionId,
            redirectUri: `${resolvePublicOrigin(req)}${WORK_IQ_CALLBACK_PATH}`,
            state: flow.state,
            codeChallenge: flow.codeChallenge,
        });
        const res = NextResponse.json({ authorizeUrl });
        flow.bind(res);
        return res;
    }),
);
