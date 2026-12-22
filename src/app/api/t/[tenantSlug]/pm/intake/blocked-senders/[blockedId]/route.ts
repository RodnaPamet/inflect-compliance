/**
 * Unblock a sender of PM intake (DELETE, `pm_intake.manage`; Islestone module
 * A9c; Islestone's route of the same path, same licensor).
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { unblockSender } from '@/app-layer/usecases/pm/intake-blocked-senders';

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; blockedId: string }>('pm_intake.manage', async (_req: NextRequest, { params }, ctx) => {
        await unblockSender(ctx, params.blockedId);
        return jsonResponse({ ok: true });
    }),
);
