/**
 * Take one person out of a private project, or leave it oneself (Islestone module
 * 8.4d). It takes `pm_projects.view`, so that a Viewer may leave; the use case asks who
 * may take out somebody else.
 */
import type { NextRequest } from 'next/server';

import { takeOutOfProject } from '@/app-layer/usecases/pm/project-access';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string; userId: string }>('pm_projects.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await takeOutOfProject(ctx, params.projectId, params.userId));
    }),
);
