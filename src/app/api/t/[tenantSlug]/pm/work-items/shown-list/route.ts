/**
 * A list of work items the assistant showed, read back for the card below its
 * answer (roadmap 7.3): `?address=`, the list's page with its filters, answered
 * with what it is filtered by, in names the reader may see now, how many work
 * items it holds, and whether they may save it as a view. What is gone and what
 * the reader may not see are told alike. Under `pm_work_items.view`; the
 * usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { describeShownList } from '@/app-layer/usecases/pm/shown-list';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_work_items.view', async (req: NextRequest, _args, ctx) =>
        jsonResponse(await describeShownList(ctx, req.nextUrl.searchParams.get('address') ?? '')),
    ),
);
