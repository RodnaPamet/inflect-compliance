/**
 * Save the mapping (`If-Match` names the version); a saved one asks for a new dry run.
 *
 * (Islestone module A39a; Islestone's route of the same path, same licensor.)
 * Under `pm_admin.manage`, a signed-in person's; a 404 while the deployment's
 * `PM_IMPORTS` is closed.
 */
import type { NextRequest } from 'next/server';

import { ImportMappingSchema } from '@/app-layer/schemas/pm/import.schemas';
import { setImportMapping } from '@/app-layer/usecases/pm/work-import';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { whenPmImportsOpen } from '@/lib/pm/import/http';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';

export const PUT = withApiErrorHandling(
    whenPmImportsOpen(
        requirePermission<{ tenantSlug: string; importId: string }>('pm_admin.manage', async (req: NextRequest, { params }, ctx) => {
            const mapping = await parseJsonBody(req, ImportMappingSchema);
            return jsonResponse(await setImportMapping(ctx, params.importId, mapping, expectedVersionFrom(req)));
        }),
    ),
);
