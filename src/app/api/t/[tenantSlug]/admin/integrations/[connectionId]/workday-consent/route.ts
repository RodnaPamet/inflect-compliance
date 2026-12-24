/**
 * Start the OAuth2 consent flow for a Workday connection (#3595).
 *
 * POST returns the authorize URL and sets a sealed, short-lived HttpOnly cookie
 * naming the workspace, this connection and the administrator
 * (`connection-consent-flows.ts`). The browser navigates there; Workday
 * redirects back to the tenant-agnostic callback, which reads the cookie, asks
 * for this route's permission again and attaches the token pair.
 *
 * ═══ WHY THIS ROUTE DID NOT EXIST ═══
 *
 * `buildWorkdayAuthorizeUrl` has been correct and uncalled since it was
 * written, so a Workday connection could never obtain its first refresh token
 * and `validateConnection` told operators to "complete the OAuth consent" with
 * nothing to complete it through. A unit test over an exported function proves
 * the function works, never that anything calls it.
 *
 * The connection must already exist and carry its Workday identifiers — the
 * usecase refuses otherwise, BEFORE the admin is sent anywhere. Redirecting a
 * half-configured connection to Workday would return a code that cannot be
 * exchanged, after the admin had already consented.
 */
import { NextRequest, NextResponse } from 'next/server';

import { buildWorkdayAuthorizeUrl } from '@/app-layer/integrations/providers/workday/token';
import { workdayConsentTarget } from '@/app-layer/usecases/workday-connection-consent';
import { workdayConsentFlow } from '@/app-layer/integrations/connection-consent-flows';
import { withApiErrorHandling } from '@/lib/errors/api';
import { resolvePublicOrigin } from '@/lib/http/request-origin';
import { requirePermission } from '@/lib/security/permission-middleware';

type Params = { tenantSlug: string; connectionId: string };

export const POST = withApiErrorHandling(
    requirePermission<Params>(
        'admin.manage',
        async (req: NextRequest, { params }, ctx) => {
            const { host, tenant, clientId } = await workdayConsentTarget(ctx, params.connectionId);

            const flow = workdayConsentFlow.prepare({
                tenantSlug: params.tenantSlug,
                userId: ctx.userId,
                connectionId: params.connectionId,
            });
            const origin = resolvePublicOrigin(req);
            const redirectUri = `${origin}/api/integrations/workday/callback`;

            // `clientSecret` is not needed to BUILD the URL and is deliberately
            // not fetched into this frame — the builder's type asks for the
            // whole client, so an empty string is passed for the one field that
            // would be a credential sitting in a route handler for no reason.
            const authorizeUrl = buildWorkdayAuthorizeUrl({
                client: { host, tenant, clientId, clientSecret: '' },
                redirectUri,
                state: flow.state,
            });

            const res = NextResponse.json({ authorizeUrl });
            flow.bind(res);
            return res;
        },
    ),
);
