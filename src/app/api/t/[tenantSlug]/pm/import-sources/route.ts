/**
 * The workspace's connected import sources, newest first (GET), and "Connect"
 * (POST): the site and the token are checked at Jira before anything is stored.
 *
 * (Islestone module A39d; Islestone's route of the same path, same licensor.)
 * Under `pm_admin.manage`, a signed-in person's; a 404 while the deployment's
 * `PM_IMPORTS` is closed, and connecting a 404 while `PM_IMPORT_JIRA` is: the
 * list and the removal stay, so a stored credential can always be removed.
 */
import type { NextRequest } from 'next/server';

import { ConnectJiraSourceSchema } from '@/app-layer/schemas/pm/import.schemas';
import { connectJiraSource, listImportSources } from '@/app-layer/usecases/pm/import-source';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { whenPmImportsOpen, whenPmJiraImportsOpen } from '@/lib/pm/import/http';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    whenPmImportsOpen(
        requirePermission<{ tenantSlug: string }>('pm_admin.manage', async (_req: NextRequest, _args, ctx) => {
            return jsonResponse({ sources: await listImportSources(ctx) });
        }),
    ),
);

export const POST = withApiErrorHandling(
    whenPmJiraImportsOpen(
        requirePermission<{ tenantSlug: string }>('pm_admin.manage', async (req: NextRequest, _args, ctx) => {
            const { site, email, token, label } = await parseJsonBody(req, ConnectJiraSourceSchema);
            return jsonResponse(await connectJiraSource(ctx, { site, email, token, label }), { status: 201 });
        }),
    ),
);
