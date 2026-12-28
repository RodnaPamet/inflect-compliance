/**
 * One file of an export of the whole workspace (Islestone module 8.3a). GET
 * (`pm.export`, a signed-in person alone), recorded before it is handed out: a
 * redirect to the store's own link, which lives five minutes, or the bytes where the
 * store has no links. A 404 once the export's week is over, and while the
 * deployment's `PM_WORKSPACE_EXPORT` is closed.
 */
import type { NextRequest } from 'next/server';

import { readWorkspaceExportPart } from '@/app-layer/usecases/pm/workspace-export';
import { WorkspaceExportPartSchema } from '@/app-layer/schemas/pm/export.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { fileReadResponse, refuseCrossSite } from '@/lib/pm/files/http';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; exportId: string; part: string }>('pm.export', async (req: NextRequest, { params }, ctx) => {
        refuseCrossSite(req);
        const { part } = WorkspaceExportPartSchema.parse({ part: params.part });
        // Never a token: the bytes are answered here where the store has no links.
        return fileReadResponse(await readWorkspaceExportPart(ctx, params.exportId, part), '');
    }),
);
