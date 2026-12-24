/**
 * Add a recipient list to a work item's watchers: the people it names now who
 * may see the item watch it, each free to stop. (Islestone module A12g; Islestone's route of the
 * same path, same licensor; its owner decision 139.)
 *
 * Key `pm_work_items.edit`, the key adding another person as a watcher takes.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { addRecipientListAsWatchers } from '@/app-layer/usecases/pm/recipient-list';
import { AddRecipientListWatchersSchema } from '@/app-layer/schemas/pm/recipient-list.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.edit', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(await addRecipientListAsWatchers(ctx, params.workItemId, (await parseJsonBody(req, AddRecipientListWatchersSchema)).listId));
    }),
);
