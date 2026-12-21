/**
 * A work item's marked answer: mark a comment of the item (PUT; an open item
 * moves to a Done state in the same write) and clear it (DELETE; the state
 * stays). `If-Match` optional, the version increases. (Islestone module A10c;
 * Islestone's route of the same path, same licensor, its owner decisions 113
 * to 118.) The route asks `pm_work_items.edit`; the usecase asks the module
 * gate and the key again, and refuses an API key or an agent (403
 * `NOT_A_PERSON`) and a type that hides the answer (400 `FIELD_HIDDEN`).
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { clearWorkItemAnswer, markWorkItemAnswer } from '@/app-layer/usecases/pm/work-item-answer';
import { MarkWorkItemAnswerSchema } from '@/app-layer/schemas/pm/work-item.schemas';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { parseJsonBody } from '@/lib/validation/route';

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, MarkWorkItemAnswerSchema);
        return jsonResponse(await markWorkItemAnswer(ctx, params.workItemId, input, expectedVersionFrom(req)));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.edit', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(await clearWorkItemAnswer(ctx, params.workItemId, expectedVersionFrom(req)));
    }),
);
