/**
 * The workspace's connected import sources, newest first (GET), and "Connect"
 * (POST): a Jira site or a Linear workspace, whose token or key is checked there
 * before anything is stored.
 *
 * (Islestone modules A39d and A40a; Islestone's route of the same path, same licensor.)
 * Under `pm_admin.manage`, a signed-in person's; a 404 while the deployment's
 * `PM_IMPORTS` is closed, and connecting a 404 while the source's own switch
 * (`PM_IMPORT_JIRA`, `PM_IMPORT_LINEAR`) is: the list and the removal stay, so a
 * stored credential can always be removed.
 */
import type { NextRequest } from 'next/server';

import { ConnectImportSourceSchema } from '@/app-layer/schemas/pm/import.schemas';
import { connectLinearSource } from '@/app-layer/usecases/pm/import-linear-source';
import { connectJiraSource, listImportSources } from '@/app-layer/usecases/pm/import-source';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { whenPmImportsOpen, whenPmSourceImportsOpen } from '@/lib/pm/import/http';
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
    whenPmSourceImportsOpen(
        requirePermission<{ tenantSlug: string }>('pm_admin.manage', async (req: NextRequest, _args, ctx) => {
            const input = await parseJsonBody(req, ConnectImportSourceSchema);
            if (input.kind === 'LINEAR') return jsonResponse(await connectLinearSource(ctx, { token: input.token, label: input.label }), { status: 201 });
            const { site, email, token, label } = input;
            return jsonResponse(await connectJiraSource(ctx, { site, email, token, label }), { status: 201 });
        }),
    ),
);
