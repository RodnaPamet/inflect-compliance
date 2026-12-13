import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/lib/security/permission-middleware';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import { resolvePublicOrigin } from '@/lib/http/request-origin';
import {
    WORK_IQ_CALLBACK_PATH,
    prepareWorkIqOAuthFlow,
} from '@/app-layer/integrations/providers/microsoft-agent-365/work-iq-flow';
import { disconnectWorkIq, getWorkIqStatus, startWorkIqConsent } from '@/app-layer/usecases/agent-365-work-iq';

/**
 * A member's Microsoft sign-in for Work IQ (Microsoft Agent 365, Step 5a).
 *
 * GET    — whether Work IQ is set up here, and whether this member holds a
 *          token for their next run (when it stops working; never the token).
 * POST   — start "Connect Microsoft for Work IQ": returns the sign-in URL and
 *          binds the flow (PKCE verifier, member, workspace) to the browser in
 *          a sealed cookie sent only to the callback. `?agentId=` is where the
 *          member is sent back to.
 * DELETE — forget this member's staged token.
 *
 * Gated as starting a run is: the run pages' view keys here, and the usecase
 * asks for a person with the role-tier write.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>({ keys: ['admin.view', 'admin.agent_registry_view'], mode: 'any' }, async (_req, _args, ctx) =>
        jsonResponse(await getWorkIqStatus(ctx)),
    ),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>(
        { keys: ['admin.view', 'admin.agent_registry_view'], mode: 'any' },
        async (req: NextRequest, { params }, ctx) => {
            const flow = prepareWorkIqOAuthFlow({
                tenantSlug: params.tenantSlug,
                userId: ctx.userId,
                agentId: req.nextUrl.searchParams.get('agentId'),
            });
            const { authorizeUrl } = await startWorkIqConsent(ctx, {
                redirectUri: `${resolvePublicOrigin(req)}${WORK_IQ_CALLBACK_PATH}`,
                state: flow.state,
                codeChallenge: flow.codeChallenge,
            });
            const res = NextResponse.json({ authorizeUrl });
            flow.bind(res);
            return res;
        },
    ),
);

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>({ keys: ['admin.view', 'admin.agent_registry_view'], mode: 'any' }, async (_req, _args, ctx) =>
        jsonResponse(await disconnectWorkIq(ctx)),
    ),
);
