/**
 * Start the OAuth2 consent flow for an OrangeHRM connection (#3594).
 *
 * POST returns the authorize URL and sets a sealed, short-lived HttpOnly cookie
 * naming the workspace, this connection and the administrator
 * (`connection-consent-flows.ts`). The browser navigates there; the instance
 * redirects back to the tenant-agnostic callback, which reads the cookie, asks
 * for this route's permission again and attaches the token pair.
 *
 * The connection must already exist and carry its instance URL, client id and
 * client secret — the usecase refuses otherwise, BEFORE the admin is sent
 * anywhere. Redirecting a half-configured connection to the instance would
 * return a code that cannot be exchanged, after the admin had already
 * consented.
 *
 * Unlike the MCP flow, the authorize endpoint is on the CUSTOMER'S OWN HOST, so
 * the URL is built through `assertOrangeHrmHost` — a second check of a host
 * that already passed config validation, at the moment it is about to receive a
 * browser redirect carrying this deployment's callback address.
 */
import { NextRequest, NextResponse } from 'next/server';

import { buildOrangeHrmAuthorizeUrl } from '@/app-layer/integrations/providers/orangehrm/token';
import { orangeHrmConsentTarget } from '@/app-layer/usecases/orangehrm-connection-consent';
import { orangeHrmConsentFlow } from '@/app-layer/integrations/connection-consent-flows';
import { withApiErrorHandling } from '@/lib/errors/api';
import { resolvePublicOrigin } from '@/lib/http/request-origin';
import { requirePermission } from '@/lib/security/permission-middleware';

type Params = { tenantSlug: string; connectionId: string };

export const POST = withApiErrorHandling(
    requirePermission<Params>(
        'admin.manage',
        async (req: NextRequest, { params }, ctx) => {
            const { host, clientId } = await orangeHrmConsentTarget(ctx, params.connectionId);

            const flow = orangeHrmConsentFlow.prepare({
                tenantSlug: params.tenantSlug,
                userId: ctx.userId,
                connectionId: params.connectionId,
            });
            const origin = resolvePublicOrigin(req);
            const redirectUri = `${origin}/api/integrations/orangehrm/callback`;

            const authorizeUrl = buildOrangeHrmAuthorizeUrl({
                client: { host, clientId },
                redirectUri,
                state: flow.state,
            });

            const res = NextResponse.json({ authorizeUrl });
            flow.bind(res);
            return res;
        },
    ),
);
