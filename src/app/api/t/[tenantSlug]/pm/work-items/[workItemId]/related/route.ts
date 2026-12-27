/**
 * The work items and pages near a work item in meaning (GET; Islestone module
 * 6.5c), without the item itself. The route asks `pm_work_items.view`; the
 * usecase asks the module gate and the key again, and answers 404 for an item the
 * caller cannot see. Limited with `/pm/search/related`, in one budget: each
 * request embeds the item's text.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { relatedSearchLimited } from '@/lib/pm/search/http';
import { requirePermission } from '@/lib/security/permission-middleware';
import { findRelatedToWorkItem } from '@/app-layer/usecases/pm/related';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; workItemId: string }>('pm_work_items.view', async (req: NextRequest, { params }, ctx) => {
        return relatedSearchLimited(req, ctx) ?? jsonResponse(await findRelatedToWorkItem(ctx, params.workItemId));
    }),
);
