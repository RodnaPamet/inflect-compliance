/**
 * One import: its file, mapping, dry run, progress, outcome and what the reader may do.
 *
 * (Islestone module A39a; Islestone's route of the same path, same licensor.)
 * Under `pm_admin.manage`, a signed-in person's; a 404 while the deployment's
 * `PM_IMPORTS` is closed.
 */
import type { NextRequest } from 'next/server';

import { getWorkImport } from '@/app-layer/usecases/pm/work-import';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { whenPmImportsOpen } from '@/lib/pm/import/http';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    whenPmImportsOpen(
        requirePermission<{ tenantSlug: string; importId: string }>('pm_admin.manage', async (_req: NextRequest, { params }, ctx) => {
            return jsonResponse(await getWorkImport(ctx, params.importId));
        }),
    ),
);
