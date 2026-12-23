/**
 * One item template: change, archive, restore and reorder (PATCH) and delete
 * (DELETE). (Islestone module A7c1; Islestone's route of the same path, same
 * licensor.) Items made from it keep what it gave them.
 *
 * Keys: `pm_projects.edit` (Islestone's decision 71). The usecase asks the
 * module gate and the key again; a template of another project is a 404.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { deleteWorkItemTemplate, updateWorkItemTemplate } from '@/app-layer/usecases/pm/work-item-template';
import { UpdateWorkItemTemplateSchema } from '@/app-layer/schemas/pm/template.schemas';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { tenantSlug: string; projectId: string; templateId: string };

export const PATCH = withApiErrorHandling(
    requirePermission<Params>('pm_projects.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, UpdateWorkItemTemplateSchema);
        return jsonResponse(await updateWorkItemTemplate(ctx, params.projectId, params.templateId, input));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<Params>('pm_projects.edit', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await deleteWorkItemTemplate(ctx, params.projectId, params.templateId));
    }),
);
