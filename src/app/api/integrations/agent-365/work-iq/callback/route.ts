import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { getTenantCtx } from '@/app-layer/context';
import type { RequestContext } from '@/app-layer/types';
import { resolvePublicOrigin } from '@/lib/http/request-origin';
import { logger } from '@/lib/observability/logger';
import { tenantRefusesSideDoor } from '@/lib/edition/tenant-edition';
import {
    WORK_IQ_CALLBACK_PATH,
    clearWorkIqOAuthFlow,
    readWorkIqOAuthFlow,
} from '@/app-layer/integrations/providers/microsoft-agent-365/work-iq-flow';
import { completeWorkIqConsent, type WorkIqConnectOutcome } from '@/app-layer/usecases/agent-365-work-iq';
import {
    completeWorkIqToolReview,
    type WorkIqToolReviewOutcome,
} from '@/app-layer/usecases/agent-365-work-iq-tool-review';
import {
    completeWorkIqWriteApproval,
    type WorkIqWriteApprovalOutcome,
} from '@/app-layer/usecases/agent-365-work-iq-write-approval';

/**
 * Where Microsoft returns after a member signs in for Work IQ (Microsoft Agent
 * 365, Step 5a). The redirect URI of the customer's sign-in app.
 *
 * Outside /t/[tenantSlug] because the sign-in app has one fixed redirect URI.
 * The workspace, the member, the agent page to return to and the PKCE verifier
 * come from the sealed flow cookie (`work-iq-flow.ts`), signed by the server
 * and sent only to this path. The session must be the member who started the
 * flow.
 *
 * It also serves a reviewer reading a Work IQ server's tools (Step 5b2): the
 * flow's `purpose` says which, so the sign-in app keeps one redirect URI. A
 * tool review returns to the External tools page with `?connectionId=` and
 * `?workiqtools=<outcome>` from `WORK_IQ_TOOL_REVIEW_OUTCOMES`. And a person
 * approving a Work IQ write (Step 5b4b), who returns to the proposals page
 * focused on the proposal, with `?workiqwrite=<outcome>` from
 * `WORK_IQ_WRITE_APPROVAL_OUTCOMES`.
 *
 * EVERY OUTCOME IS A REDIRECT, to the agent page (or the agents list) with
 * `?workiq=<outcome>` from the closed `WORK_IQ_CONNECT_OUTCOMES`, and the flow
 * cookie is spent whatever happened. With no signed flow, the redirect goes to
 * the workspace picker: an unsigned cookie's slug is never trusted. Nothing
 * Microsoft sends (the code, an error description) is logged or shown.
 */
export const GET = withApiErrorHandling(async (req: NextRequest) => {
    const url = req.nextUrl;
    const origin = resolvePublicOrigin(req);

    const back = (slug: string | null, agentId: string | null, outcome: WorkIqConnectOutcome) => {
        const path = !slug
            ? '/tenants'
            : agentId
              ? `/t/${encodeURIComponent(slug)}/agents/${encodeURIComponent(agentId)}`
              : `/t/${encodeURIComponent(slug)}/agents`;
        const to = new URL(path, origin);
        to.searchParams.set('workiq', outcome);
        const res = NextResponse.redirect(to);
        clearWorkIqOAuthFlow(res);
        return res;
    };

    const backToTools = (slug: string, connectionId: string, outcome: WorkIqToolReviewOutcome) => {
        const to = new URL(`/t/${encodeURIComponent(slug)}/agents/external-tools`, origin);
        to.searchParams.set('connectionId', connectionId);
        to.searchParams.set('workiqtools', outcome);
        const res = NextResponse.redirect(to);
        clearWorkIqOAuthFlow(res);
        return res;
    };

    const backToProposal = (slug: string, proposalId: string, outcome: WorkIqWriteApprovalOutcome) => {
        const to = new URL(`/t/${encodeURIComponent(slug)}/agents/proposals`, origin);
        to.searchParams.set('proposal', proposalId);
        to.searchParams.set('workiqwrite', outcome);
        const res = NextResponse.redirect(to);
        clearWorkIqOAuthFlow(res);
        return res;
    };

    const read = readWorkIqOAuthFlow(req, url.searchParams.get('state'));
    if (!read.ok) {
        logger.warn('work iq callback rejected: flow not bound', { component: 'work-iq-callback', reason: read.reason });
        return back(read.tenantSlug, read.agentId, 'flow_invalid');
    }
    const { flow } = read;
    const review = flow.purpose === 'TOOL_REVIEW' && flow.connectionId ? flow.connectionId : null;
    const approval = flow.purpose === 'APPROVE_WRITE' && flow.proposalId ? flow.proposalId : null;
    const backFor = (outcome: WorkIqConnectOutcome & WorkIqToolReviewOutcome & WorkIqWriteApprovalOutcome) =>
        approval
            ? backToProposal(flow.tenantSlug, approval, outcome)
            : review
              ? backToTools(flow.tenantSlug, review, outcome)
              : back(flow.tenantSlug, flow.agentId, outcome);

    let ctx: RequestContext;
    try {
        ctx = await getTenantCtx({ tenantSlug: flow.tenantSlug }, req);
    } catch (err) {
        logger.warn('work iq callback rejected: no tenant context', {
            component: 'work-iq-callback',
            error: err instanceof Error ? err.name : 'unknown',
        });
        return backFor('flow_invalid');
    }
    // The session must be the member who started the flow: a browser that
    // changed session in between must not file one person's token under another.
    if (ctx.userId !== flow.userId) {
        logger.warn('work iq callback rejected: flow started by another member', {
            component: 'work-iq-callback',
            tenantId: ctx.tenantId,
        });
        return backFor('flow_invalid');
    }
    // An integration callback is a side door the audit edition refuses: Work IQ
    // is an AI feature, and a workspace switched to that edition keeps none.
    if (await tenantRefusesSideDoor({ tenantId: ctx.tenantId }, 'integration-inbound')) {
        return backFor('not_available');
    }

    if (url.searchParams.get('error')) {
        const declined = url.searchParams.get('error') === 'access_denied';
        return backFor(declined ? 'declined' : 'consent_required');
    }
    const code = url.searchParams.get('code');
    if (!code) return backFor('exchange_failed');

    if (approval) {
        try {
            const outcome = await completeWorkIqWriteApproval(ctx, {
                proposalId: approval,
                code,
                codeVerifier: flow.codeVerifier,
                redirectUri: `${origin}${WORK_IQ_CALLBACK_PATH}`,
            });
            return backToProposal(flow.tenantSlug, approval, outcome);
        } catch (err) {
            logger.warn('work iq callback: write approval failed', {
                component: 'work-iq-callback',
                tenantId: ctx.tenantId,
                error: err instanceof Error ? err.name : 'unknown',
            });
            return backToProposal(flow.tenantSlug, approval, 'exchange_failed');
        }
    }

    if (review) {
        try {
            const outcome = await completeWorkIqToolReview(ctx, {
                connectionId: review,
                code,
                codeVerifier: flow.codeVerifier,
                redirectUri: `${origin}${WORK_IQ_CALLBACK_PATH}`,
            });
            return backToTools(flow.tenantSlug, review, outcome);
        } catch (err) {
            logger.warn('work iq callback: tool review failed', {
                component: 'work-iq-callback',
                tenantId: ctx.tenantId,
                error: err instanceof Error ? err.name : 'unknown',
            });
            return backToTools(flow.tenantSlug, review, 'exchange_failed');
        }
    }

    try {
        const outcome = await completeWorkIqConsent(ctx, {
            code,
            codeVerifier: flow.codeVerifier,
            redirectUri: `${origin}${WORK_IQ_CALLBACK_PATH}`,
        });
        return back(flow.tenantSlug, flow.agentId, outcome);
    } catch (err) {
        logger.warn('work iq callback: completion failed', {
            component: 'work-iq-callback',
            tenantId: ctx.tenantId,
            error: err instanceof Error ? err.name : 'unknown',
        });
        return backFor('exchange_failed');
    }
});
