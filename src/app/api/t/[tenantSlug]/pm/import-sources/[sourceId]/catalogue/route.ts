/**
 * What a connected source has to import, read from it: the projects a Jira site's
 * account can browse, the teams a Linear key can read.
 *
 * (Islestone modules A39d and A40a; Islestone's route of the same path, same licensor.)
 * Under `pm_admin.manage`, a signed-in person's; a 404 while the deployment's
 * `PM_IMPORTS` or the source's own switch is closed.
 */
import type { NextRequest } from 'next/server';

import { readImportSourceCatalogue } from '@/app-layer/usecases/pm/import-source';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { whenPmSourceImportsOpen } from '@/lib/pm/import/http';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    whenPmSourceImportsOpen(
        requirePermission<{ tenantSlug: string; sourceId: string }>('pm_admin.manage', async (_req: NextRequest, { params }, ctx) => {
            return jsonResponse(await readImportSourceCatalogue(ctx, params.sourceId));
        }),
    ),
);
