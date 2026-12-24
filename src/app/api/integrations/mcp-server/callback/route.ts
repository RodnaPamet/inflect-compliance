/**
 * Entra consent callback for an MCP server connection (tenant-agnostic).
 *
 * ONE registered redirect URI serves every tenant. The IC tenant, the target
 * connection and the administrator who started the flow ride in a sealed
 * HttpOnly cookie (`mcpServerConsentFlow`), and the `state` query parameter must
 * be the id it names.
 *
 * THE URL IS NEVER TRUSTED ON ITS OWN. Before anything is exchanged the session
 * must be that administrator, with a membership that still holds
 * `admin.manage`, the start route's key — a callback that accepted the query alone would let anyone who
 * could make a browser follow a link attach a credential to somebody else's
 * connection.
 *
 * It always redirects to the integrations page, success or failure, so an admin
 * lands somewhere they can act rather than on a blank error.
 */
import { tenantRefusesSideDoor } from '@/lib/edition/tenant-edition';
import { NextRequest, NextResponse } from 'next/server';

import { getTenantCtx } from '@/app-layer/context';
import { assertCanAdmin } from '@/app-layer/policies/common';
import { mcpServerConsentFlow } from '@/app-layer/integrations/connection-consent-flows';
import { completeMcpConsent } from '@/app-layer/usecases/mcp-connection-consent';
import { withApiErrorHandling } from '@/lib/errors/api';
import { resolvePublicOrigin } from '@/lib/http/request-origin';
import { edgeLogger } from '@/lib/observability/edge-logger';
import { assertPermission } from '@/lib/security/assert-permission';

export const GET = withApiErrorHandling(async (req: NextRequest): Promise<NextResponse> => {
    const origin = resolvePublicOrigin(req);
    const params = req.nextUrl.searchParams;

    const read = mcpServerConsentFlow.read(req, params.get('state'));
    // Null unless the cookie carries our signature.
    const tenantSlug = read.ok ? read.flow.tenantSlug : read.tenantSlug;

    const fail = (reason: string, status = 'error') => {
        // The REASON, never the code or any query value: the URL carries an
        // authorization code, and a log line is somewhere it must not reach.
        edgeLogger.warn('MCP consent callback rejected', { component: 'mcp', reason });
        const url = tenantSlug
            ? new URL(`/t/${tenantSlug}/admin/integrations?mcp=${status}`, origin)
            : new URL('/', origin);
        const res = NextResponse.redirect(url);
        mcpServerConsentFlow.clear(res);
        return res;
    };

    if (params.get('error')) return fail(params.get('error') ?? 'consent_error', 'declined');

    const code = params.get('code');
    if (!code) return fail('missing_code');
    if (!read.ok) return fail(`flow_${read.reason.toLowerCase()}`);
    const { flow } = read;
    if (!flow.connectionId) return fail('flow_malformed');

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
        await assertPermission(ctx, 'admin.manage', { method: 'GET', path: mcpServerConsentFlow.callbackPath });
    } catch {
        return fail('not_authorised');
    }

    try {
        await completeMcpConsent(ctx, {
            connectionId: flow.connectionId,
            code,
            // Must match the value sent to /authorize byte for byte, or Entra
            // refuses the exchange. Rebuilt from the same helper rather than
            // carried in the cookie, so the two cannot disagree.
            redirectUri: `${origin}/api/integrations/mcp-server/callback`,
        });
    } catch (err) {
        edgeLogger.warn('MCP consent exchange failed', {
            component: 'mcp',
            reason: err instanceof Error ? err.name : 'non-Error thrown',
        });
        return fail('exchange_failed');
    }

    const res = NextResponse.redirect(
        new URL(`/t/${tenantSlug}/admin/integrations?mcp=connected`, origin),
    );
    mcpServerConsentFlow.clear(res);
    return res;
});
