/**
 * The workspace's imports, newest first (GET); an import made from a connected
 * source (POST; a 404 as well while the source's own switch is closed): one
 * project of a Jira site (A39d) or one team of a Linear workspace (A40a). A file's
 * import is made at `csv`.
 *
 * (Islestone module A39a; Islestone's route of the same path, same licensor.)
 * Under `pm_admin.manage`, a signed-in person's; a 404 while the deployment's
 * `PM_IMPORTS` is closed.
 */
import type { NextRequest } from 'next/server';

import { CreateSourceImportSchema } from '@/app-layer/schemas/pm/import.schemas';
import { createLinearImport } from '@/app-layer/usecases/pm/import-linear-source';
import { createJiraImport } from '@/app-layer/usecases/pm/import-source';
import { listWorkImports } from '@/app-layer/usecases/pm/work-import';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { whenPmImportsOpen, whenPmSourceImportsOpen } from '@/lib/pm/import/http';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    whenPmImportsOpen(
        requirePermission<{ tenantSlug: string }>('pm_admin.manage', async (_req: NextRequest, _args, ctx) => {
            return jsonResponse({ imports: await listWorkImports(ctx) });
        }),
    ),
);

export const POST = withApiErrorHandling(
    whenPmSourceImportsOpen(
        requirePermission<{ tenantSlug: string }>('pm_admin.manage', async (req: NextRequest, _args, ctx) => {
            const input = await parseJsonBody(req, CreateSourceImportSchema);
            if ('teamId' in input) return jsonResponse(await createLinearImport(ctx, { sourceId: input.sourceId, teamId: input.teamId, previousImportId: input.previousImportId }), { status: 201 });
            const { sourceId, projectKey, jql, previousImportId } = input;
            return jsonResponse(await createJiraImport(ctx, { sourceId, projectKey, jql, previousImportId }), { status: 201 });
        }),
    ),
);
