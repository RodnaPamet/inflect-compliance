/**
 * Move a work item: reorder it (`position`), drop it on a board column
 * (`stateId`, `If-Match` optional), re-parent it (`parentId`) or move it with
 * its sub-items to another project (`projectId`). (Islestone module A2b;
 * Islestone's route of the same path, same licensor.) The route asks its key;
 * the usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { moveWorkItemOnBoard, moveWorkItemToProject, reorderWorkItem, reparentWorkItem } from '@/app-layer/usecases/pm/work-item-moves';
import { MoveWorkItemSchema } from '@/app-layer/schemas/pm/work-item.schemas';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, MoveWorkItemSchema);
        if (input.projectId !== undefined) {
            return jsonResponse(await moveWorkItemToProject(ctx, params.workItemId, { projectId: input.projectId, position: input.position, confirmWhoSees: input.confirmWhoSees }));
        }
        if (input.stateId !== undefined) {
            return jsonResponse(await moveWorkItemOnBoard(ctx, params.workItemId, { stateId: input.stateId, position: input.position }, expectedVersionFrom(req)));
        }
        if (input.parentId !== undefined) {
            return jsonResponse(await reparentWorkItem(ctx, params.workItemId, { parentId: input.parentId, position: input.position }, expectedVersionFrom(req)));
        }
        return jsonResponse(await reorderWorkItem(ctx, params.workItemId, input.position ?? {}));
    }),
);
