/**
 * Undo a completed import within 30 days: 202, the body's `confirmation` is the
 * project's key.
 *
 * (Islestone module A39a; Islestone's route of the same path, same licensor.)
 * Under `pm_admin.manage`, a signed-in person's; a 404 while the deployment's
 * `PM_IMPORTS` is closed.
 */
import type { NextRequest } from 'next/server';

import { ImportUndoSchema } from '@/app-layer/schemas/pm/import.schemas';
import { undoImport } from '@/app-layer/usecases/pm/work-import';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { whenPmImportsOpen } from '@/lib/pm/import/http';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    whenPmImportsOpen(
        requirePermission<{ tenantSlug: string; importId: string }>('pm_admin.manage', async (req: NextRequest, { params }, ctx) => {
            const input = await parseJsonBody(req, ImportUndoSchema);
            return jsonResponse(await undoImport(ctx, params.importId, input, expectedVersionFrom(req)), { status: 202 });
        }),
    ),
);
