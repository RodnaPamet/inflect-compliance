/**
 * "Connect Google Calendar" / "Connect Outlook Calendar" (Islestone module
 * A18a; Islestone's `calendar-sync/connect` route, sub-phase 3.3b, same
 * licensor; its owner decisions 234 to 237): `POST ?provider=google|microsoft`
 * under `pm_work_items.view`, keyed off the caller, never a user id in the
 * route. Where the caller has a calendar connected already, their work items are
 * added to it and it answers `{ connected: true }` (owner decision 825);
 * otherwise `{ authorizeUrl }`, which the browser navigates to, with Platform's
 * sealed flow cookie. Refused 409 `CALENDAR_SYNC_OFF`, `PROVIDER_NOT_CONFIGURED`,
 * `MICROSOFT_NOT_AUTHORISED` or `CALENDAR_DISCONNECTING`; a 404 while the
 * deployment's `PM_CALENDAR_SYNC` is closed.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { resolvePublicOrigin } from '@/lib/http/request-origin';
import { requirePermission } from '@/lib/security/permission-middleware';
import { startCalendarConnect } from '@/app-layer/usecases/pm/calendar-connection';
import { providerParam } from '@/app-layer/schemas/pm/calendar-sync.schemas';
import { whenCalendarSyncOpen } from '@/lib/pm/calendar-sync/http';

export const POST = withApiErrorHandling(
    whenCalendarSyncOpen(
        requirePermission<{ tenantSlug: string }>('pm_work_items.view', async (req: NextRequest, _args, ctx) => {
            const started = await startCalendarConnect(ctx, providerParam(req.nextUrl.searchParams.get('provider')), resolvePublicOrigin(req));
            if (started.connected) return jsonResponse({ connected: true });
            const res = jsonResponse({ authorizeUrl: started.authorizeUrl });
            started.bind(res);
            return res;
        }),
    ),
);
