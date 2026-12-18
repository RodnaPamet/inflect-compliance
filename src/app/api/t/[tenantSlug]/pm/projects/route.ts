/**
 * Projects: list the visible ones (`?teamId=`, `?includeArchived=true`) and
 * create. (Islestone module A2; Islestone's route of the same path, same
 * licensor.)
 *
 * Keys: reads take `pm_projects.view`; teams, workflows, types and labels are
 * changed under `pm_admin.manage`; projects under `pm_projects.create`,
 * `.edit` and `.archive`. The usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { createProject, listProjects } from '@/app-layer/usecases/pm/project';
import { CreateProjectSchema, ListProjectsQuery } from '@/app-layer/schemas/pm/work-config.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_projects.view', async (req: NextRequest, _args, ctx) => {
        const query = ListProjectsQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listProjects(ctx, query));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_projects.create', async (req: NextRequest, _args, ctx) => {
        const input = await parseJsonBody(req, CreateProjectSchema);
        return jsonResponse(await createProject(ctx, input), { status: 201 });
    }),
);
