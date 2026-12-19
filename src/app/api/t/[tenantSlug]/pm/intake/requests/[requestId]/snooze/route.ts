/**
 * Snooze a PM intake request until a day after today (POST,
 * `pm_intake.triage`; `If-Match` required). Islestone module A8; Islestone's
 * route of the same path, same licensor.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { snoozeIntakeRequest } from '@/app-layer/usecases/pm/intake-request';
import { SnoozeIntakeRequestSchema } from '@/app-layer/schemas/pm/intake.schemas';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; requestId: string }>('pm_intake.triage', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, SnoozeIntakeRequestSchema);
        return jsonResponse(await snoozeIntakeRequest(ctx, params.requestId, input, expectedVersionFrom(req)));
    }),
);
