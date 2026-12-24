/**
 * My notification preferences in the PM module (Islestone module A12e;
 * Islestone's route of the same name, same licensor; its owner decision 132).
 * `GET`: one row per kind of notification, my choice or the default, and what
 * happens under the workspace's settings. `PUT { rows }`: change some kinds, or
 * reset one to its default; audited. Every row is keyed by the caller, so the
 * key is `pm.view`, which every role but Guest holds.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { UpdatePreferencesSchema } from '@/app-layer/schemas/pm/notification.schemas';
import { getMyPmNotificationPreferences, updateMyPmNotificationPreferences } from '@/app-layer/usecases/pm/notification-preferences';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm.view', async (_req: NextRequest, _args, ctx) => jsonResponse(await getMyPmNotificationPreferences(ctx))),
);

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm.view', async (req: NextRequest, _args, ctx) => {
        const { rows } = await parseJsonBody(req, UpdatePreferencesSchema);
        return jsonResponse(await updateMyPmNotificationPreferences(ctx, rows));
    }),
);
