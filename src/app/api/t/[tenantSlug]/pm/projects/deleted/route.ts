/**
 * The deleted projects the caller may restore, the last deleted first, with who
 * deleted each and until when it can come back (GET; Islestone module f5). The key
 * is the restore's own, `pm_projects.archive`; the usecase asks the module gate and
 * the key again, and leaves out a private project the caller does not see.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { listDeletedProjects } from '@/app-layer/usecases/pm/project';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_projects.archive', async (_req: NextRequest, _args, ctx) => {
        return jsonResponse(await listDeletedProjects(ctx));
    }),
);
