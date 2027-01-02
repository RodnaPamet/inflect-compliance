import { NextRequest } from 'next/server';

import { StartCompanyPapersSchema } from '@/app-layer/schemas/company-papers.schemas';
import { getCompanyPapers, startCompanyPapers } from '@/app-layer/usecases/company-papers';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';

/** The company papers list: each paper with its open round, its owner and what was done before. */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('tasks.view', async (_req: NextRequest, _routeArgs, ctx) => jsonResponse(await getCompanyPapers(ctx))),
);

/**
 * Open a task for every paper that has none, or for the ones named. `tasks.create`
 * at the route; the usecase asks `tasks.assign` too, because each gets an owner.
 */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('tasks.create', async (req: NextRequest, _routeArgs, ctx) => {
        const body = await parseJsonBody(req, StartCompanyPapersSchema);
        const result = await startCompanyPapers(ctx, body);
        return jsonResponse(result, { status: result.opened.length > 0 ? 201 : 200 });
    }),
);
