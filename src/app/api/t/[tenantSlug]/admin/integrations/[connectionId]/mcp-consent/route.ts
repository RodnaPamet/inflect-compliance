/**
 * Start the Entra consent flow for an MCP server connection.
 *
 * POST returns the authorize URL and sets a sealed, short-lived HttpOnly cookie
 * naming the workspace, this connection and the administrator
 * (`connection-consent-flows.ts`). The browser navigates there; Microsoft
 * redirects back to the tenant-agnostic callback, which reads the cookie, asks
 * for this route's permission again and attaches the refresh token.
 *
 * The connection must already exist and carry its Entra identifiers — the
 * usecase refuses otherwise, BEFORE the admin is sent anywhere. Redirecting a
 * half-configured connection to Microsoft would return a code that cannot be
 * exchanged, after the admin had already consented.
 */
import { NextRequest, NextResponse } from 'next/server';

import { buildMcpAuthorizeUrl } from '@/app-layer/integrations/mcp/token';
import { mcpConsentTarget } from '@/app-layer/usecases/mcp-connection-consent';
import { mcpServerConsentFlow } from '@/app-layer/integrations/connection-consent-flows';
import { withApiErrorHandling } from '@/lib/errors/api';
import { resolvePublicOrigin } from '@/lib/http/request-origin';
import { requirePermission } from '@/lib/security/permission-middleware';

type Params = { tenantSlug: string; connectionId: string };

export const POST = withApiErrorHandling(
    requirePermission<Params>(
        'admin.manage',
        async (req: NextRequest, { params }, ctx) => {
            const { tenantId, clientId } = await mcpConsentTarget(ctx, params.connectionId);

            const flow = mcpServerConsentFlow.prepare({
                tenantSlug: params.tenantSlug,
                userId: ctx.userId,
                connectionId: params.connectionId,
            });
            const origin = resolvePublicOrigin(req);
            const redirectUri = `${origin}/api/integrations/mcp-server/callback`;

            const authorizeUrl = buildMcpAuthorizeUrl({
                tenantId,
                clientId,
                redirectUri,
                state: flow.state,
            });

            const res = NextResponse.json({ authorizeUrl });
            flow.bind(res);
            return res;
        },
    ),
);
