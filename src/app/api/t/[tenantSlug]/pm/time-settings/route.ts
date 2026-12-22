/**
 * The workspace's time tracking settings (Islestone module A20a; Islestone's
 * route of the same name, same licensor; its owner decisions 268 and 269):
 * "Timesheets need approval" and the recipient list told of submitted weeks.
 * GET asks `pm_time.view`; PUT `pm_admin.manage` (`If-Match` optional), audited
 * `TIME_SETTINGS_SET`. The usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getTimeSettings, setTimeSettings } from '@/app-layer/usecases/pm/timesheet';
import { TimeSettingsSchema } from '@/app-layer/schemas/pm/timesheet.schemas';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_time.view', async (_req: NextRequest, _args, ctx) => jsonResponse(await getTimeSettings(ctx))),
);

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_admin.manage', async (req: NextRequest, _args, ctx) => {
        const input = await parseJsonBody(req, TimeSettingsSchema);
        return jsonResponse(await setTimeSettings(ctx, input, expectedVersionFrom(req)));
    }),
);
