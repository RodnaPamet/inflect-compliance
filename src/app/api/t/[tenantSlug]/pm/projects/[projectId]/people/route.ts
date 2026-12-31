/**
 * Put people in a private project (Islestone module 8.4d). The route takes
 * `pm_projects.edit`; the use case asks who may, as for the project's access.
 */
import type { NextRequest } from 'next/server';

import { AddProjectPeopleSchema } from '@/app-layer/schemas/pm/project-access.schemas';
import { addProjectPeople } from '@/app-layer/usecases/pm/project-access';
import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_projects.edit', async (req: NextRequest, { params }, ctx) => {
        return jsonResponse(await addProjectPeople(ctx, params.projectId, await parseJsonBody(req, AddProjectPeopleSchema)));
    }),
);
