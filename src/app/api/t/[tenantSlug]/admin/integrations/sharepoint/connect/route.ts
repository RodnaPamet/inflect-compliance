import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/lib/security/permission-middleware';
import { sharePointConsentFlow } from '@/app-layer/integrations/connection-consent-flows';
import { withApiErrorHandling } from '@/lib/errors/api';
import { resolvePublicOrigin } from '@/lib/http/request-origin';
import { buildSharePointAuthorizeUrl } from '@/app-layer/integrations/providers/sharepoint';

/**
 * SP-1 — start the SharePoint delegated-consent flow.
 *
 * POST → returns the Entra authorize URL and sets a sealed, short-lived HttpOnly
 * cookie naming the workspace and the administrator
 * (`connection-consent-flows.ts`). The browser navigates to the URL; Microsoft
 * redirects back to the tenant-agnostic callback, which reads the cookie, asks
 * for this route's permission again and creates the connection.
 *
 * Gated by `admin.manage`.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>(
        'admin.manage',
        async (req: NextRequest, { params }, ctx) => {
            const flow = sharePointConsentFlow.prepare({ tenantSlug: params.tenantSlug, userId: ctx.userId });
            const origin = resolvePublicOrigin(req);
            const redirectUri = `${origin}/api/integrations/sharepoint/callback`;
            const authorizeUrl = buildSharePointAuthorizeUrl({ redirectUri, state: flow.state });

            const res = NextResponse.json({ authorizeUrl });
            flow.bind(res);
            return res;
        },
    ),
);
