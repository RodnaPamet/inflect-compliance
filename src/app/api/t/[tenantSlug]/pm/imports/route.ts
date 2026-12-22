/**
 * The workspace's imports, newest first (GET); a Jira import made from a
 * connected source and one of its projects (POST, A39d; a 404 as well while
 * `PM_IMPORT_JIRA` is closed). A file's import is made at `csv`.
 *
 * (Islestone module A39a; Islestone's route of the same path, same licensor.)
 * Under `pm_admin.manage`, a signed-in person's; a 404 while the deployment's
 * `PM_IMPORTS` is closed.
 */
import type { NextRequest } from 'next/server';

import { CreateJiraImportSchema } from '@/app-layer/schemas/pm/import.schemas';
import { createJiraImport } from '@/app-layer/usecases/pm/import-source';
import { listWorkImports } from '@/app-layer/usecases/pm/work-import';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { whenPmImportsOpen, whenPmJiraImportsOpen } from '@/lib/pm/import/http';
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
    whenPmJiraImportsOpen(
        requirePermission<{ tenantSlug: string }>('pm_admin.manage', async (req: NextRequest, _args, ctx) => {
            const { sourceId, projectKey, jql, previousImportId } = await parseJsonBody(req, CreateJiraImportSchema);
            return jsonResponse(await createJiraImport(ctx, { sourceId, projectKey, jql, previousImportId }), { status: 201 });
        }),
    ),
);
