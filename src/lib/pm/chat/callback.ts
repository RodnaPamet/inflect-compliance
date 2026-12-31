/**
 * What both of Slack's callbacks do before their own work (Islestone module
 * A38b; Islestone's `src/lib/chat/callback.ts`, sub-phase 5.4a, same licensor),
 * as calendar sync's callback does. A callback is a signed-in path outside the
 * workspace's tree, because Slack returns to fixed addresses.
 *
 * Nothing is asked of Slack and nothing is stored unless the sealed state cookie
 * verifies for this purpose, its nonce is the returned `state` and was never
 * used, and its person is the session's. Then `requirePermission` for the
 * state's workspace, an audited 403 otherwise, and Slack's `error`, its code
 * only. Every answer is a redirect with an outcome from a closed list.
 * Server-only.
 */
import type { NextRequest } from 'next/server';

import type { RequestContext } from '@/app-layer/types';
import { isAppError } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { requirePermission } from '@/lib/security/permission-middleware';

import { redirectFromSlack, slackErrorCode } from './http';
import { chatStateMatches, claimChatStateNonce, unsealChatState, type ChatOAuthPurpose, type ChatOAuthState } from './oauth-state';
import type { ChatCallbackOutcome } from './types';

export interface SlackCallback {
    purpose: ChatOAuthPurpose;
    cookieName: string;
    permission: 'pm_integrations.manage' | 'pm_work_items.view';
    /** The page the browser goes back to, in the workspace of this slug. */
    page: (tenantSlug: string) => string;
    complete: (ctx: RequestContext, req: NextRequest, code: string, sealed: ChatOAuthState) => Promise<ChatCallbackOutcome>;
}

export async function answerSlackCallback(req: NextRequest, { purpose, cookieName, permission, page, complete }: SlackCallback): Promise<Response> {
    const sealed = unsealChatState(req.cookies.get(cookieName)?.value, purpose);
    const back = (path: string, outcome: ChatCallbackOutcome) => redirectFromSlack(req, cookieName, path, outcome);
    if (!sealed || !chatStateMatches(req.nextUrl.searchParams.get('state'), sealed)) {
        logger.warn('slack callback refused: state missing or mismatched', { component: 'pm-chat', purpose, hasCookie: req.cookies.has(cookieName) });
        // An unverified state names no workspace to go back to.
        return back(sealed ? page(sealed.tenantSlug) : '/tenants', 'failed');
    }
    const home = page(sealed.tenantSlug);
    const handler = requirePermission<{ tenantSlug: string }>(permission, async (request, _args, ctx) => {
        const about = { component: 'pm-chat', purpose, tenantId: ctx.tenantId };
        if (ctx.userId !== sealed.userId) {
            logger.warn('slack callback refused: the state belongs to another person', about);
            return back(home, 'failed');
        }
        if (!(await claimChatStateNonce(sealed.nonce))) {
            logger.warn('slack callback refused: the state was used before or cannot be proved unused', about);
            return back(home, 'failed');
        }
        const errorCode = slackErrorCode(request.nextUrl.searchParams.get('error'));
        if (errorCode) {
            logger.info('declined at slack', { ...about, errorCode });
            return back(home, 'declined');
        }
        const code = request.nextUrl.searchParams.get('code');
        if (!code || code.length > 1024) return back(home, 'failed');
        try {
            return back(home, await complete(ctx, request, code, sealed));
        } catch (err) {
            logger.warn('slack callback failed after slack returned', { ...about, error: err instanceof Error ? err.name : 'unknown' });
            return back(home, 'failed');
        }
    });
    try {
        return await handler(req, { params: Promise.resolve({ tenantSlug: sealed.tenantSlug }) });
    } catch (err) {
        // A refusal by the workspace's gates (audited by requirePermission when it is the key).
        if (isAppError(err) && (err.status === 401 || err.status === 403 || err.status === 404)) return back('/tenants', 'failed');
        throw err;
    }
}
