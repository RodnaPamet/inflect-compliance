/**
 * Time entries: a person's Monday-to-Sunday week (GET
 * `?week=YYYY-MM-DD[&userId=]`) and add time to one work item by hand (POST).
 * (Islestone module A19c; Islestone's route of the same path, same licensor;
 * its owner decisions 260 to 267 and 278.) A write asks `pm_time.track`, the
 * week that key or `pm_time.view`; the usecase asks the module gate and the key
 * again, `pm_time.approve` for another member's week, and a signed-in person
 * for a write (403 `NOT_A_PERSON`).
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { addTimeEntry, getTimeWeek } from '@/app-layer/usecases/pm/time-entry';
import { CreateTimeEntrySchema, TimeWeekQuerySchema } from '@/app-layer/schemas/pm/time-entry.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>({ keys: ['pm_time.track', 'pm_time.view'], mode: 'any' }, async (req: NextRequest, _args, ctx) => {
        const query = TimeWeekQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await getTimeWeek(ctx, query));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_time.track', async (req: NextRequest, _args, ctx) => {
        const input = await parseJsonBody(req, CreateTimeEntrySchema);
        return jsonResponse(await addTimeEntry(ctx, input), { status: 201 });
    }),
);
