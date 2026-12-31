/**
 * A work item's imported changes: the source's history of the item, read-only,
 * oldest first, 100 a page, with the item's visibility; and the source key the
 * item came with.
 *
 * (Islestone module A39d; Islestone's route of the same path, same licensor.)
 * Open whatever the imports' switch says: what was imported is the item's.
 */
import type { NextRequest } from 'next/server';

import { ImportedChangesQuerySchema } from '@/app-layer/schemas/pm/import.schemas';
import { listImportedChanges } from '@/app-layer/usecases/pm/imported-change';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.view', async (req: NextRequest, { params }, ctx) => {
        const query = ImportedChangesQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listImportedChanges(ctx, params.workItemId, query));
    }),
);
