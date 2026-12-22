/**
 * Mint an item's presence token (POST; Islestone module A28c; Islestone's route
 * of the same path, sub-phase 4.3c, same licensor; its owner decision 434).
 * Under `pm_work_items.view`. The item's detail presents it to the
 * collaboration server when it joins the item's "Here now" room and every 45
 * seconds after; it binds the caller's sign-in session (read from the request's
 * own session cookie, never from the body), the workspace and the item, is
 * always `read`, and lives 60 seconds. An item the caller cannot read is a 404.
 * Rate-limited per person in its own scope, as a page's collaboration token is:
 * an open item asks again every 45 seconds.
 */
import type { NextRequest } from 'next/server';

import { mintPresenceToken } from '@/app-layer/usecases/pm/work-item-presence';
import { env } from '@/env';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { PM_COLLAB_TOKEN_LIMIT } from '@/lib/security/rate-limit';
import { boundSessionOf } from '@/lib/security/session-tracker';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.view', async (req: NextRequest, { params }, ctx) => {
        const minted = await mintPresenceToken(ctx, params.workItemId, ctx.apiKeyId ? null : await boundSessionOf(req, ctx.userId));
        return jsonResponse(minted, { headers: { 'Cache-Control': 'no-store' } });
    }),
    {
        rateLimit: {
            config: PM_COLLAB_TOKEN_LIMIT,
            scope: 'pm-presence-token',
            // Per person, from the session only.
            getUserId: async (request) => {
                const { getToken } = await import('next-auth/jwt');
                const token = await getToken({ req: request, secret: env.AUTH_SECRET });
                return typeof token?.sub === 'string' ? token.sub : null;
            },
        },
    },
);
