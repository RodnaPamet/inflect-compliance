/**
 * Reopen a snoozed, declined or merged PM intake request (POST,
 * `pm_intake.triage`; `If-Match` required). Islestone module A8; Islestone's
 * route of the same path, same licensor.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { reopenIntakeRequest } from '@/app-layer/usecases/pm/intake-request';
import { expectedVersionFrom } from '@/lib/pm/if-match';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; requestId: string }>('pm_intake.triage', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(await reopenIntakeRequest(ctx, params.requestId, expectedVersionFrom(req)));
    }),
);
