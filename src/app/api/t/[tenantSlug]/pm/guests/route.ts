/**
 * Whether the workspace has guests of its projects, and which levels a project may give
 * (Islestone module 8.4g). GET (`pm_admin.view`). PUT (`pm_admin.guests`, the module's
 * Owners) with `If-Match` the version read (409 `VERSION_CONFLICT`). A 404 where the
 * deployment has none.
 */
import type { NextRequest } from 'next/server';

import { GuestSettingsSchema } from '@/app-layer/schemas/pm/project-guests.schemas';
import { getGuestSettings, saveGuestSettings } from '@/app-layer/usecases/pm/guest-settings';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(requirePermission<{ tenantSlug: string }>('pm_admin.view', async (_req: NextRequest, _args, ctx) => jsonResponse(await getGuestSettings(ctx))));

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_admin.guests', async (req: NextRequest, _args, ctx) => {
        return jsonResponse(await saveGuestSettings(ctx, await parseJsonBody(req, GuestSettingsSchema), expectedVersionFrom(req)));
    }),
);
