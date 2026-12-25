/**
 * A work item's delegate, the agent beside its assignee (Islestone module 6.3a):
 * read it with its agent sessions (GET), hand the item to an agent (PUT), take
 * the agent off it (DELETE). `If-Match` is optional on both writes. Taking it
 * off is also the item's assignee's to do, which the usecase asks.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { delegateWorkItem, getWorkItemDelegate, removeDelegate } from '@/app-layer/usecases/pm/delegate';
import { DelegateWorkItemSchema } from '@/app-layer/schemas/pm/work-item.schemas';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { tenantSlug: string; workItemId: string };

export const GET = withApiErrorHandling(
    requirePermission<Params>('pm_work_items.view', async (_req: NextRequest, { params }, ctx) => jsonResponse(await getWorkItemDelegate(ctx, params.workItemId))),
);

export const PUT = withApiErrorHandling(
    requirePermission<Params>('pm_work_items.delegate', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, DelegateWorkItemSchema);
        return jsonResponse(await delegateWorkItem(ctx, params.workItemId, input, expectedVersionFrom(req)));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<Params>('pm_work_items.view', async (req: NextRequest, { params }, ctx) => jsonResponse(await removeDelegate(ctx, params.workItemId, expectedVersionFrom(req)))),
);
