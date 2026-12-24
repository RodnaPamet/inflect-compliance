/**
 * The caller's timer (Islestone module A19d; Islestone's route of the same
 * path, same licensor; its owner decisions 262 and 263).
 *
 *   - GET: the running timer with its item, or `{ timer: null }`; the
 *     module's frame reads it on window focus.
 *   - POST `{ workItemId, timeZone }`: start one, stopping and recording the
 *     timer that was on; it counts on today's date in the browser's zone. A
 *     race of two starts is 409 `TIMER_ON`.
 *
 * The route asks `pm_time.track`; the usecase asks the module gate and the key
 * again, and a signed-in person for a start (403 `NOT_A_PERSON`).
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getRunningTimer, startTimer } from '@/app-layer/usecases/pm/time-entry';
import { StartTimerSchema } from '@/app-layer/schemas/pm/time-entry.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_time.track', async (_req: NextRequest, _args, ctx) => {
        return jsonResponse(await getRunningTimer(ctx));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_time.track', async (req: NextRequest, _args, ctx) => {
        const input = await parseJsonBody(req, StartTimerSchema);
        return jsonResponse(await startTimer(ctx, input), { status: 201 });
    }),
);
