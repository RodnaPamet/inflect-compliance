/**
 * Where Google and Microsoft return after a member connects their calendar
 * (Islestone module A18a; Islestone's `integrations/calendar/callback` route,
 * sub-phase 3.3b, same licensor; its ADR 0011 §6). Outside the workspace's tree
 * because each provider redirects to one fixed URI, and apart from Platform's
 * own calendar callback, which stores another connection. A signed-in path, not
 * public and not a machine caller.
 *
 * Nothing is stored unless the sealed state cookie verifies, its nonce is the
 * returned `state` and has never been used, and the state's user is the
 * session's: a state minted for another person or workspace is refused. Then
 * `requirePermission('pm_work_items.view')` for the state's workspace (an
 * audited 403 otherwise), the provider's `error` (its code only), and the
 * usecase: the switch and the consent asked again, the code exchanged with the
 * PKCE verifier, the dedicated calendar, the connection. Every answer is a
 * redirect to the member's notification preferences with an outcome from a
 * closed list; a 404 while the deployment's `PM_CALENDAR_SYNC` is closed.
 */
import type { NextRequest } from 'next/server';

import { completeCalendarConnect } from '@/app-layer/usecases/pm/calendar-connection';
import { withApiErrorHandling } from '@/lib/errors/api';
import { isAppError } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { calendarRedirectUri, providerErrorCode, redirectBack, whenCalendarSyncOpen, type ConnectCallbackOutcome } from '@/lib/pm/calendar-sync/http';
import { CONNECT_STATE_COOKIE, claimStateNonce, stateMatches, unsealCalendarState } from '@/lib/pm/calendar-sync/oauth-state';
import { requirePermission } from '@/lib/security/permission-middleware';

const REFUSAL_OUTCOME: Readonly<Record<string, ConnectCallbackOutcome>> = {
    CALENDAR_SYNC_OFF: 'sync_off',
    MICROSOFT_NOT_AUTHORISED: 'not_authorised',
    MODULE_READ_ONLY: 'read_only',
};

export const GET = withApiErrorHandling(
    whenCalendarSyncOpen(async (req: NextRequest) => {
        const sealed = unsealCalendarState(req.cookies.get(CONNECT_STATE_COOKIE)?.value);
        if (!sealed || !stateMatches(req.nextUrl.searchParams.get('state'), sealed)) {
            logger.warn('calendar callback refused: state missing or mismatched', { component: 'pm-calendar-sync', hasCookie: req.cookies.has(CONNECT_STATE_COOKIE) });
            // An unverified state names no workspace to go back to.
            return redirectBack(req, sealed ? `/t/${sealed.tenantSlug}/pm/inbox/notification-preferences` : '/tenants', 'failed');
        }
        const preferences = `/t/${sealed.tenantSlug}/pm/inbox/notification-preferences`;

        const handler = requirePermission<{ tenantSlug: string }>('pm_work_items.view', async (request, _args, ctx) => {
            const back = (outcome: ConnectCallbackOutcome) => redirectBack(request, preferences, outcome);
            const about = { component: 'pm-calendar-sync', tenantId: ctx.tenantId, provider: sealed.provider };
            if (ctx.userId !== sealed.userId) {
                // Minted for somebody else: nothing is stored.
                logger.warn('calendar callback refused: the state belongs to another person', about);
                return back('failed');
            }
            if (!(await claimStateNonce(sealed.nonce))) {
                logger.warn('calendar callback refused: the state was used before or cannot be proved unused', about);
                return back('failed');
            }
            const errorCode = providerErrorCode(request.nextUrl.searchParams.get('error'));
            if (errorCode) {
                logger.info('calendar consent declined at the provider', { ...about, errorCode });
                return back('declined');
            }
            const code = request.nextUrl.searchParams.get('code');
            if (!code || code.length > 4096) return back('failed');
            try {
                return back(await completeCalendarConnect(ctx, { provider: sealed.provider, code, codeVerifier: sealed.verifier, redirectUri: calendarRedirectUri(request) }));
            } catch (err) {
                const reason = isAppError(err) ? (err.details as { reason?: string } | undefined)?.reason : undefined;
                const outcome = reason ? REFUSAL_OUTCOME[reason] : undefined;
                if (!outcome) logger.warn('calendar connection failed after the provider returned', { ...about, status: (err as { status?: unknown })?.status ?? null });
                return back(outcome ?? 'failed');
            }
        });
        try {
            return await handler(req, { params: Promise.resolve({ tenantSlug: sealed.tenantSlug }) });
        } catch (err) {
            // A refusal by the workspace's gates (audited by requirePermission when it is the key).
            if (isAppError(err) && (err.status === 401 || err.status === 403 || err.status === 404)) return redirectBack(req, '/tenants', 'failed');
            throw err;
        }
    }),
);
