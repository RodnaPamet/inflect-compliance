/**
 * Stop the caller's timer (Islestone module A19d; Islestone's route of the
 * same path, same licensor; its owner decision 263): the whole minutes since
 * it started, rounded to the nearest, at most 12 hours, or fewer when
 * `minutes` says so; under 30 seconds it is discarded. 409 `TIMER_OFF` when
 * none is on. The route asks `pm_time.track`; the usecase asks the module
 * gate, the key and a signed-in person again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { stopTimer } from '@/app-layer/usecases/pm/time-entry';
import { StopTimerSchema } from '@/app-layer/schemas/pm/time-entry.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_time.track', async (req: NextRequest, _args, ctx) => {
        const input = await parseJsonBody(req, StopTimerSchema);
        return jsonResponse(await stopTimer(ctx, input));
    }),
);
