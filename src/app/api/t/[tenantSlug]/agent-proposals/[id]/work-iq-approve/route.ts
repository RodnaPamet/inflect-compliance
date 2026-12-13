import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/lib/security/permission-middleware';
import { withApiErrorHandling } from '@/lib/errors/api';
import { resolvePublicOrigin } from '@/lib/http/request-origin';
import {
    WORK_IQ_CALLBACK_PATH,
    prepareWorkIqOAuthFlow,
} from '@/app-layer/integrations/providers/microsoft-agent-365/work-iq-flow';
import { startWorkIqWriteApproval } from '@/app-layer/usecases/agent-365-work-iq-write-approval';

/**
 * Approve a Work IQ write with your own Microsoft sign-in (Microsoft Agent
 * 365, Step 5b4b).
 *
 * POST returns the sign-in URL and binds the flow (PKCE verifier, approver,
 * workspace, proposal) to the browser in the sealed cookie the Work IQ
 * callback reads. The callback approves the proposal through the ordinary
 * approval and sends the write on the approver's token; nothing is approved
 * here.
 *
 * The approve route's own gate; the usecase also asks for a person and for
 * the approval permission of the proposal's kind.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; id: string }>(
        { keys: ['admin.view', 'admin.agent_registry_view'], mode: 'any' },
        async (req: NextRequest, routeArgs, ctx) => {
            const { tenantSlug, id } = await routeArgs.params;
            const flow = prepareWorkIqOAuthFlow({
                tenantSlug,
                userId: ctx.userId,
                purpose: 'APPROVE_WRITE',
                proposalId: id,
            });
            const { authorizeUrl } = await startWorkIqWriteApproval(ctx, {
                proposalId: id,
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
