/**
 * "Connect Google Calendar" / "Connect Outlook Calendar" (Islestone module
 * A18a; Islestone's `calendar-sync/connect` route, sub-phase 3.3b, same
 * licensor; its owner decisions 234 to 237): `POST ?provider=google|microsoft`
 * under `pm_work_items.view`, keyed off the caller, never a user id in the
 * route. Answers `{ authorizeUrl }`, which the browser navigates to, and sets
 * the sealed state cookie the callback checks. Refused 409 `CALENDAR_SYNC_OFF`,
 * `PROVIDER_NOT_CONFIGURED` or `MICROSOFT_NOT_AUTHORISED`; a 404 while the
 * deployment's `PM_CALENDAR_SYNC` is closed.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { startCalendarConnect } from '@/app-layer/usecases/pm/calendar-connection';
import { providerParam } from '@/app-layer/schemas/pm/calendar-sync.schemas';
import { calendarRedirectUri, stateCookieOptions, whenCalendarSyncOpen } from '@/lib/pm/calendar-sync/http';

export const POST = withApiErrorHandling(
    whenCalendarSyncOpen(
        requirePermission<{ tenantSlug: string }>('pm_work_items.view', async (req: NextRequest, _args, ctx) => {
            const { authorizeUrl, stateCookie } = await startCalendarConnect(ctx, providerParam(req.nextUrl.searchParams.get('provider')), calendarRedirectUri(req));
            const res = jsonResponse({ authorizeUrl });
            res.cookies.set(stateCookie.name, stateCookie.value, stateCookieOptions());
            return res;
        }),
    ),
);
