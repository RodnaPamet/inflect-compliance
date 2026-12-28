/**
 * Reject what the assistant suggested, where the person asked for it (Islestone
 * module 6.4c): nothing is written. The usecase asks whose suggestion it is and
 * who may decide; the review queue then asks all it asks on its own page.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { decideSuggestion } from '@/app-layer/usecases/pm/suggestions';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; proposalId: string }>('pm_work_items.view', async (_req: NextRequest, { params }, ctx) =>
        jsonResponse(await decideSuggestion(ctx, params.proposalId, 'reject')),
    ),
);
