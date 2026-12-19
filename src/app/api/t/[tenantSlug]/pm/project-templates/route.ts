/**
 * The workspace's project templates: list (GET, names for anyone who creates
 * projects; with counts, and `?includeArchived=true`, for a manager) and
 * "Save as template" (POST, from a project). (Islestone module A7c2;
 * Islestone's route of the same path, same licensor.)
 *
 * Keys: listed under `pm_projects.create`, saved under `pm_admin.manage`
 * (Islestone's decision 71). The usecase asks the module gate and the key
 * again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { listProjectTemplates, saveProjectAsTemplate } from '@/app-layer/usecases/pm/project-template';
import { SaveProjectTemplateSchema } from '@/app-layer/schemas/pm/template.schemas';
import { IncludeArchivedQuery } from '@/app-layer/schemas/pm/work-config.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_projects.create', async (req: NextRequest, _route, ctx) => {
        const query = IncludeArchivedQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listProjectTemplates(ctx, query));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_admin.manage', async (req: NextRequest, _route, ctx) => {
        const input = await parseJsonBody(req, SaveProjectTemplateSchema);
        return jsonResponse(await saveProjectAsTemplate(ctx, input), { status: 201 });
    }),
);
