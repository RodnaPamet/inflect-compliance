/**
 * Write to the agent at work on a work item: an answer, or a further word
 * (Islestone module 6.3a). Open to whoever may hand work to agents and to the
 * item's assignee, which the usecase asks.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { promptDelegate } from '@/app-layer/usecases/pm/delegate';
import { PromptDelegateSchema } from '@/app-layer/schemas/pm/work-item.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.view', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, PromptDelegateSchema);
        return jsonResponse(await promptDelegate(ctx, params.workItemId, input), { status: 201 });
    }),
);
