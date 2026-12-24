import { NextRequest, NextResponse } from 'next/server';
import { tenantRefusesSideDoor } from '@/lib/edition/tenant-edition';
import { withApiErrorHandling } from '@/lib/errors/api';
import { resolvePublicOrigin } from '@/lib/http/request-origin';
import { getTenantCtx } from '@/app-layer/context';
import { assertCanAdmin } from '@/app-layer/policies/common';
import { sharePointConsentFlow } from '@/app-layer/integrations/connection-consent-flows';
import { completeSharePointConnect } from '@/app-layer/integrations/providers/sharepoint';
import { edgeLogger } from '@/lib/observability/edge-logger';
import { assertPermission } from '@/lib/security/assert-permission';

/**
 * SP-1 — SharePoint delegated-consent callback (tenant-agnostic).
 *
 * Microsoft redirects here after the admin consents. This is a single
 * registered redirect URI for all tenants; the IC tenant and the administrator
 * who started the flow ride in a sealed HttpOnly cookie
 * (`sharePointConsentFlow`), and the `state` query param must be the id it
 * names. Before the code is exchanged the session must be that administrator,
 * with a membership that still holds `admin.manage`, the start route's key.
 *
 * Always redirects back to the admin integrations page (success or error in the
 * query) so the user lands somewhere sensible regardless of outcome.
 */
export const GET = withApiErrorHandling(async (req: NextRequest): Promise<NextResponse> => {
    const origin = resolvePublicOrigin(req);
    const params = req.nextUrl.searchParams;
    const read = sharePointConsentFlow.read(req, params.get('state'));
    // Null unless the cookie carries our signature.
    const tenantSlug = read.ok ? read.flow.tenantSlug : read.tenantSlug;

    const fail = (reason: string, status = 'error') => {
        edgeLogger.warn('SharePoint consent callback rejected', { component: 'sharepoint', reason });
        const url = tenantSlug
            ? new URL(`/t/${tenantSlug}/admin/integrations?sp=${status}`, origin)
            : new URL('/', origin);
        const res = NextResponse.redirect(url);
        sharePointConsentFlow.clear(res);
        return res;
    };

    // Microsoft surfaced a consent error (declined, etc.).
    if (params.get('error')) return fail(params.get('error') ?? 'consent_error', 'declined');

    const code = params.get('code');
    if (!code) return fail('missing_code');
    if (!read.ok) return fail(`flow_${read.reason.toLowerCase()}`);
    const { flow } = read;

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
        await assertPermission(ctx, 'admin.manage', { method: 'GET', path: sharePointConsentFlow.callbackPath });
    } catch {
        return fail('not_authorised');
    }

    const redirectUri = `${origin}/api/integrations/sharepoint/callback`;
    await completeSharePointConnect(ctx, { code, redirectUri });

    const res = NextResponse.redirect(
        new URL(`/t/${tenantSlug}/admin/integrations?sp=connected`, origin),
    );
    sharePointConsentFlow.clear(res);
    return res;
});
