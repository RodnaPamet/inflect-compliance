/**
 * Close My Work's first steps for myself, for good (Islestone module 8.2). `POST`
 * without a body; a second time changes nothing. Keyed by the caller, so the key
 * is `pm.view`.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { closeFirstSteps } from '@/app-layer/usecases/pm/first-steps';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm.view', async (_req: NextRequest, _args, ctx) => {
        await closeFirstSteps(ctx);
        return jsonResponse({ closed: true });
    }),
);
