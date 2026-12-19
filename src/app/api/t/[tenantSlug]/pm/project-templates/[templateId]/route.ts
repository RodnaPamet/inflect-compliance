/**
 * One project template: rename, archive and restore (PATCH) and delete
 * (DELETE). (Islestone module A7c2; Islestone's route of the same path, same
 * licensor.) Its content is not edited here: save a project again. Projects
 * made from it keep what it gave them.
 *
 * Keys: `pm_admin.manage` (Islestone's decision 71). The usecase asks the
 * module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { deleteProjectTemplate, updateProjectTemplate } from '@/app-layer/usecases/pm/project-template';
import { UpdateProjectTemplateSchema } from '@/app-layer/schemas/pm/template.schemas';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { tenantSlug: string; templateId: string };

export const PATCH = withApiErrorHandling(
    requirePermission<Params>('pm_admin.manage', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, UpdateProjectTemplateSchema);
        return jsonResponse(await updateProjectTemplate(ctx, params.templateId, input));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<Params>('pm_admin.manage', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await deleteProjectTemplate(ctx, params.templateId));
    }),
);
