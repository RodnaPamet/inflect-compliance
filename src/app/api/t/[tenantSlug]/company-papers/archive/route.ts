import { NextRequest } from 'next/server';

import { archiveCompanyPapers } from '@/app-layer/usecases/company-papers';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

/** Cancel every open round. Finished rounds and all evidence stay. */
export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('tasks.edit', async (_req: NextRequest, _routeArgs, ctx) => jsonResponse(await archiveCompanyPapers(ctx))),
);
