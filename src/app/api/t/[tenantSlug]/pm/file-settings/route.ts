/**
 * Settings, Files (Islestone module A31a; Islestone's `file-settings` route,
 * sub-phase 4.4a, same licensor; its owner decision 453). GET (`pm_admin.view`)
 * answers the workspace's limits and switch with the deployment's ceilings and
 * the limits in force; PUT (`pm_admin.manage`) takes each limit or `null` for
 * the ceiling and the switch, with `If-Match` the version read (409
 * `VERSION_CONFLICT`), audited `FILE_SETTINGS_CHANGED`. A 404 while the
 * deployment's `PM_FILES` is closed.
 */
import type { NextRequest } from 'next/server';

import { FileSettingsSchema } from '@/app-layer/schemas/pm/file.schemas';
import { getFileSettings, setFileSettings } from '@/app-layer/usecases/pm/file-settings';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { whenPmFilesOpen } from '@/lib/pm/files/http';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    whenPmFilesOpen(requirePermission<{ tenantSlug: string }>('pm_admin.view', async (_req: NextRequest, _args, ctx) => jsonResponse(await getFileSettings(ctx)))),
);

export const PUT = withApiErrorHandling(
    whenPmFilesOpen(
        requirePermission<{ tenantSlug: string }>('pm_admin.manage', async (req: NextRequest, _args, ctx) => {
            const input = await parseJsonBody(req, FileSettingsSchema);
            return jsonResponse(await setFileSettings(ctx, input, expectedVersionFrom(req)));
        }),
    ),
);
