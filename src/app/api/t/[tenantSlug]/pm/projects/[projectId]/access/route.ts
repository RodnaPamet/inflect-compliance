/**
 * Who can see one project (Islestone module 8.4d): read it, and make the project
 * private or open it again.
 *
 * Reading takes `pm_projects.view`, changing `pm_projects.edit`. The use case then asks
 * who may: a holder of `pm_projects.manage_members` who sees the project, or whoever put
 * themselves in as they made it.
 */
import type { NextRequest } from 'next/server';

import { SetProjectAccessSchema } from '@/app-layer/schemas/pm/project-access.schemas';
import { getProjectAccess, makeProjectPrivate, openPrivateProject } from '@/app-layer/usecases/pm/project-access';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_projects.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getProjectAccess(ctx, params.projectId));
    }),
);

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_projects.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, SetProjectAccessSchema);
        return jsonResponse(input.isPrivate ? await makeProjectPrivate(ctx, params.projectId, input) : await openPrivateProject(ctx, params.projectId));
    }),
);
