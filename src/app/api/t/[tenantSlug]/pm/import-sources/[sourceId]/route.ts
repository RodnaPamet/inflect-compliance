/**
 * Remove a connected source: its credential is destroyed at once. Open while
 * the source's own switch is closed, so a stored credential can always be removed.
 *
 * (Islestone module A39d; Islestone's route of the same path, same licensor.)
 * Under `pm_admin.manage`, a signed-in person's; a 404 while the deployment's
 * `PM_IMPORTS` is closed.
 */
import type { NextRequest } from 'next/server';

import { removeImportSource } from '@/app-layer/usecases/pm/import-source';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { whenPmImportsOpen } from '@/lib/pm/import/http';
import { requirePermission } from '@/lib/security/permission-middleware';

export const DELETE = withApiErrorHandling(
    whenPmImportsOpen(
        requirePermission<{ tenantSlug: string; sourceId: string }>('pm_admin.manage', async (_req: NextRequest, { params }, ctx) => {
            return jsonResponse(await removeImportSource(ctx, params.sourceId));
        }),
    ),
);
