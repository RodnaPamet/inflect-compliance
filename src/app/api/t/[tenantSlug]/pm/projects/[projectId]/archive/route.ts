/**
 * Archive or unarchive a project (`{ archived }`). (Islestone module A2;
 * Islestone's route of the same path, same licensor.)
 *
 * Keys: reads take `pm_projects.view`; teams, workflows, types and labels are
 * changed under `pm_admin.manage`; projects under `pm_projects.create`,
 * `.edit` and `.archive`. The usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { setProjectArchived } from '@/app-layer/usecases/pm/project';
import { ArchiveProjectSchema } from '@/app-layer/schemas/pm/work-config.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_projects.archive', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, ArchiveProjectSchema);
        return jsonResponse(await setProjectArchived(ctx, params.projectId, input.archived));
    }),
);
