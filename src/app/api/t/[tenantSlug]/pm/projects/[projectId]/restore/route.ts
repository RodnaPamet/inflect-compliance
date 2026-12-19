/**
 * Restore a deleted project, and with it every item as it was. (Islestone
 * module A2; Islestone's route of the same path, same licensor.)
 *
 * Keys: reads take `pm_projects.view`; teams, workflows, types and labels are
 * changed under `pm_admin.manage`; projects under `pm_projects.create`,
 * `.edit` and `.archive`. The usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { restoreProject } from '@/app-layer/usecases/pm/project';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_projects.archive', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await restoreProject(ctx, params.projectId));
    }),
);
