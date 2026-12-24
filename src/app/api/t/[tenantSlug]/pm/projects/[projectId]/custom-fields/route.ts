/**
 * A project's custom fields: list (`?includeArchived=true`) and create.
 * (Islestone module A5a; Islestone's route of the same path, same licensor.)
 *
 * Keys: a project's fields are read under `pm_projects.view` and defined
 * under `pm_projects.edit` (A5a; Islestone's decision 58: members define
 * fields). The usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { createCustomField, listCustomFields } from '@/app-layer/usecases/pm/custom-field';
import { CreateCustomFieldSchema } from '@/app-layer/schemas/pm/custom-field.schemas';
import { IncludeArchivedQuery } from '@/app-layer/schemas/pm/work-config.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_projects.view', async (req: NextRequest, { params }, ctx) => {
        const query = IncludeArchivedQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listCustomFields(ctx, params.projectId, query));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_projects.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, CreateCustomFieldSchema);
        return jsonResponse(await createCustomField(ctx, params.projectId, input), { status: 201 });
    }),
);
