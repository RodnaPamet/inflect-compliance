/**
 * OrangeHRM OAuth2 consent callback, tenant-agnostic (#3594).
 *
 * The instance redirects here after the admin consents. This is a single
 * registered redirect URI for every tenant and every connection; the tenant,
 * the connection and the administrator who started the flow ride in a sealed
 * HttpOnly cookie (`orangeHrmConsentFlow`), and the `state` query parameter must
 * be the id it names.
 *
 * Before anything is exchanged the session must be that administrator, with a
 * membership that still holds `admin.manage`, the start route's key. The
 * connection id comes from the cookie rather than the query, so the two cannot
 * disagree.
 *
 * Always redirects back to the admin integrations page (success or error in the
 * query) so the admin lands somewhere sensible regardless of outcome.
 */
import { tenantRefusesSideDoor } from '@/lib/edition/tenant-edition';
import { NextRequest, NextResponse } from 'next/server';

import { completeOrangeHrmConsent } from '@/app-layer/usecases/orangehrm-connection-consent';
import { getTenantCtx } from '@/app-layer/context';
import { assertCanAdmin } from '@/app-layer/policies/common';
import { orangeHrmConsentFlow } from '@/app-layer/integrations/connection-consent-flows';
import { withApiErrorHandling } from '@/lib/errors/api';
import { resolvePublicOrigin } from '@/lib/http/request-origin';
import { edgeLogger } from '@/lib/observability/edge-logger';
import { assertPermission } from '@/lib/security/assert-permission';

export const GET = withApiErrorHandling(async (req: NextRequest): Promise<NextResponse> => {
    const origin = resolvePublicOrigin(req);
    const params = req.nextUrl.searchParams;
    const read = orangeHrmConsentFlow.read(req, params.get('state'));
    // Null unless the cookie carries our signature.
    const tenantSlug = read.ok ? read.flow.tenantSlug : read.tenantSlug;

    const fail = (reason: string, status = 'error'): NextResponse => {
        // The reason, never the code or the state. A consent callback's query
        // string is the one place an authorization code appears in a URL, and
        // a log line carrying it would be a single-use credential in a log
        // aggregator.
        edgeLogger.warn('OrangeHRM consent callback rejected', { component: 'orangehrm', reason });
        const url = tenantSlug
            ? new URL(`/t/${tenantSlug}/admin/integrations?ohrm=${status}`, origin)
            : new URL('/', origin);
        const res = NextResponse.redirect(url);
        orangeHrmConsentFlow.clear(res);
        return res;
    };

    // The instance surfaced a consent error (declined, etc.).
    if (params.get('error')) return fail(params.get('error') ?? 'consent_error', 'declined');

    const code = params.get('code');
    if (!code) return fail('missing_code');
    if (!read.ok) return fail(`flow_${read.reason.toLowerCase()}`);
    const { flow } = read;
    if (!flow.connectionId) return fail('flow_malformed');

    // Re-authorise as the tenant admin (session + membership + admin gate).
    let ctx;
    try {
        ctx = await getTenantCtx({ tenantSlug: flow.tenantSlug });
        // Infleqt Audit has no integrations (0H). This context is built
        // without the request, so the context builder's edition gate does
        // not see the path; the side door is asked here instead.
        if (await tenantRefusesSideDoor({ tenantId: ctx.tenantId }, 'integration-inbound')) {
            throw new Error('not in edition');
        }
        // The person who started the flow, still holding what starting it takes.
        if (ctx.userId !== flow.userId) throw new Error('started by another member');
        assertCanAdmin(ctx);
        await assertPermission(ctx, 'admin.manage', { method: 'GET', path: orangeHrmConsentFlow.callbackPath });
    } catch {
        return fail('not_authorised');
    }

    // Byte-identical to the one the consent route sent, because both derive it
    // from `resolvePublicOrigin`. league/oauth2-server compares the two and
    // answers `invalid_grant` on any difference — including a trailing slash.
    const redirectUri = `${origin}/api/integrations/orangehrm/callback`;

    try {
        await completeOrangeHrmConsent(ctx, { connectionId: flow.connectionId, code, redirectUri });
    } catch (e) {
        // Swallowed into a redirect rather than rethrown as a 500: the admin is
        // in a browser mid-flow and an error page here loses the connection
        // they were configuring. The reason is logged; the message is not put
        // in the query string, because it can carry an upstream body.
        edgeLogger.warn('OrangeHRM consent exchange failed', {
            component: 'orangehrm',
            reason: e instanceof Error ? e.message : String(e),
        });
        return fail('exchange_failed');
    }

    const res = NextResponse.redirect(
        new URL(`/t/${tenantSlug}/admin/integrations?ohrm=connected`, origin),
    );
    orangeHrmConsentFlow.clear(res);
    return res;
});
