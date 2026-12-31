/**
 * Start a dry run: 202, its job reads the source and plans every row. `fresh`
 * makes a Jira import read its source again (A39d); a call with no body does not.
 *
 * (Islestone module A39a; Islestone's route of the same path, same licensor.)
 * Under `pm_admin.manage`, a signed-in person's; a 404 while the deployment's
 * `PM_IMPORTS` is closed.
 */
import type { NextRequest } from 'next/server';

import { ImportDryRunSchema } from '@/app-layer/schemas/pm/import.schemas';
import { requestDryRun } from '@/app-layer/usecases/pm/work-import';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { whenPmImportsOpen } from '@/lib/pm/import/http';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    whenPmImportsOpen(
        requirePermission<{ tenantSlug: string; importId: string }>('pm_admin.manage', async (req: NextRequest, { params }, ctx) => {
            const { fresh } = req.headers.get('content-type')?.includes('application/json') ? await parseJsonBody(req, ImportDryRunSchema) : {};
            return jsonResponse(await requestDryRun(ctx, params.importId, expectedVersionFrom(req), { fresh }), { status: 202 });
        }),
    ),
);
