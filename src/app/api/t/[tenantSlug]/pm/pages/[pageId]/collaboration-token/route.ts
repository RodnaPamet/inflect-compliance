/**
 * Mint a page's collaboration token (POST; Islestone module A25; Islestone's
 * route of the same path, sub-phase 4.1b, same licensor; its ADR 0005 §6.2).
 * Under `pm_pages.view`. The editor's provider presents it to the
 * collaboration server when it connects and every 45 seconds after; it binds
 * the caller's sign-in session (read from the request's own session cookie,
 * never from the body), the page and the access level, and lives 60 seconds.
 * A page the caller cannot read is a 404. Rate-limited per person in its own
 * scope: an open page asks again every 45 seconds.
 */
import type { NextRequest } from 'next/server';

import { mintCollaborationToken } from '@/app-layer/usecases/pm/page-collaboration';
import { env } from '@/env';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { PM_COLLAB_TOKEN_LIMIT } from '@/lib/security/rate-limit';
import { boundSessionOf } from '@/lib/security/session-tracker';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; pageId: string }>('pm_pages.view', async (req: NextRequest, { params }, ctx) => {
        const minted = await mintCollaborationToken(ctx, params.pageId, ctx.apiKeyId ? null : await boundSessionOf(req, ctx.userId));
        return jsonResponse(minted, { headers: { 'Cache-Control': 'no-store' } });
    }),
    {
        rateLimit: {
            config: PM_COLLAB_TOKEN_LIMIT,
            scope: 'pm-collab-token',
            // Per person, from the session only.
            getUserId: async (request) => {
                const { getToken } = await import('next-auth/jwt');
                const token = await getToken({ req: request, secret: env.AUTH_SECRET });
                return typeof token?.sub === 'string' ? token.sub : null;
            },
        },
    },
);
