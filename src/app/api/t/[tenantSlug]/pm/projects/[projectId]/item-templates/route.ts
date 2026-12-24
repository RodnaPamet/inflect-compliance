/**
 * A project's item templates: list (GET, `?includeArchived=true` for the
 * archived ones too) and create (POST). (Islestone module A7c1; Islestone's
 * route of the same path, same licensor.)
 *
 * Keys: read under `pm_projects.view`, changed under `pm_projects.edit`
 * (Islestone's decision 71). The usecase asks the module gate and the key
 * again; an archived project's templates are read-only.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { createWorkItemTemplate, listWorkItemTemplates } from '@/app-layer/usecases/pm/work-item-template';
import { CreateWorkItemTemplateSchema } from '@/app-layer/schemas/pm/template.schemas';
import { IncludeArchivedQuery } from '@/app-layer/schemas/pm/work-config.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_projects.view', async (req: NextRequest, { params }, ctx) => {
        const query = IncludeArchivedQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listWorkItemTemplates(ctx, params.projectId, query));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_projects.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, CreateWorkItemTemplateSchema);
        return jsonResponse(await createWorkItemTemplate(ctx, params.projectId, input), { status: 201 });
    }),
);
