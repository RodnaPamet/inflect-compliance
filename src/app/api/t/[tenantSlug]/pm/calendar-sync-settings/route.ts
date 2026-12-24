/**
 * Whether the workspace's members may sync their calendars (Islestone module
 * A18a; Islestone's `calendar-sync/settings` route, sub-phase 3.3b, same
 * licensor; its owner decision 234), under `pm_integrations.manage`. PUT, off,
 * takes every connection down; audited `CALENDAR_SYNC_SETTINGS_SET`. A 404
 * while the deployment's `PM_CALENDAR_SYNC` is closed. The usecase asks the
 * module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getCalendarSyncSettings, setCalendarSyncEnabled } from '@/app-layer/usecases/pm/calendar-sync-settings';
import { SetCalendarSyncSettingsSchema } from '@/app-layer/schemas/pm/calendar-sync.schemas';
import { whenCalendarSyncOpen } from '@/lib/pm/calendar-sync/http';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    whenCalendarSyncOpen(requirePermission<{ tenantSlug: string }>('pm_integrations.manage', async (_req: NextRequest, _args, ctx) => jsonResponse(await getCalendarSyncSettings(ctx)))),
);

export const PUT = withApiErrorHandling(
    whenCalendarSyncOpen(
        requirePermission<{ tenantSlug: string }>('pm_integrations.manage', async (req: NextRequest, _args, ctx) => {
            return jsonResponse(await setCalendarSyncEnabled(ctx, await parseJsonBody(req, SetCalendarSyncSettingsSchema)));
        }),
    ),
);
