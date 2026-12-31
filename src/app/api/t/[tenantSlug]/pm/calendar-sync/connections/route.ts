/**
 * The caller's work items in their own calendars (Islestone module A18a; Islestone's
 * `calendar-sync/connections` route, sub-phase 3.3b, same licensor; its owner
 * decisions 235 and 239), under `pm_work_items.view`, keyed off the caller: GET
 * what may be connected and what is; `DELETE ?provider=…` takes the work items
 * out (their events, and the connection with them when nothing else uses it);
 * `POST ?provider=…` with an action puts deleted events back or makes a deleted
 * calendar again (A18b, decision 232). A 404 while the deployment's
 * `PM_CALENDAR_SYNC` is closed.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { actOnCalendarConnection, disconnectCalendar, getMyCalendarSync } from '@/app-layer/usecases/pm/calendar-connection';
import { CalendarConnectionActionSchema, providerParam } from '@/app-layer/schemas/pm/calendar-sync.schemas';
import { whenCalendarSyncOpen } from '@/lib/pm/calendar-sync/http';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    whenCalendarSyncOpen(requirePermission<{ tenantSlug: string }>('pm_work_items.view', async (_req: NextRequest, _args, ctx) => jsonResponse(await getMyCalendarSync(ctx)))),
);

export const DELETE = withApiErrorHandling(
    whenCalendarSyncOpen(
        requirePermission<{ tenantSlug: string }>('pm_work_items.view', async (req: NextRequest, _args, ctx) => {
            return jsonResponse(await disconnectCalendar(ctx, providerParam(req.nextUrl.searchParams.get('provider'))));
        }),
    ),
);

export const POST = withApiErrorHandling(
    whenCalendarSyncOpen(
        requirePermission<{ tenantSlug: string }>('pm_work_items.view', async (req: NextRequest, _args, ctx) => {
            const { action } = await parseJsonBody(req, CalendarConnectionActionSchema);
            return jsonResponse(await actOnCalendarConnection(ctx, providerParam(req.nextUrl.searchParams.get('provider')), action));
        }),
    ),
);
