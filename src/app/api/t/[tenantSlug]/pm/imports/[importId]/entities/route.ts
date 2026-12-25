/**
 * The rows of one outcome, or the refusals the dry run plans, 100 a page.
 *
 * (Islestone module A39a; Islestone's route of the same path, same licensor.)
 * Under `pm_admin.manage`, a signed-in person's; a 404 while the deployment's
 * `PM_IMPORTS` is closed.
 */
import type { NextRequest } from 'next/server';

import { ImportEntitiesQuerySchema } from '@/app-layer/schemas/pm/import.schemas';
import { listImportEntities } from '@/app-layer/usecases/pm/work-import';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { whenPmImportsOpen } from '@/lib/pm/import/http';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    whenPmImportsOpen(
        requirePermission<{ tenantSlug: string; importId: string }>('pm_admin.manage', async (req: NextRequest, { params }, ctx) => {
            const query = ImportEntitiesQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
            return jsonResponse(await listImportEntities(ctx, params.importId, query));
        }),
    ),
);
