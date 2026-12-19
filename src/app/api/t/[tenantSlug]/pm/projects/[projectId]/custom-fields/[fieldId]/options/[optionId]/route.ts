/**
 * One option of a field: rename, recolour, archive or restore (PATCH);
 * delete an option no value holds (DELETE; one in use is refused with
 * `OPTION_IN_USE`, archive it instead). (Islestone module A5a; Islestone's
 * route of the same path, same licensor.)
 *
 * Keys: a project's fields are read under `pm_projects.view` and defined
 * under `pm_projects.edit` (A5a; Islestone's decision 58: members define
 * fields). The usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { deleteCustomFieldOption, updateCustomFieldOption } from '@/app-layer/usecases/pm/custom-field';
import { UpdateCustomFieldOptionSchema } from '@/app-layer/schemas/pm/custom-field.schemas';
import { parseJsonBody } from '@/lib/validation/route';

type Params = { tenantSlug: string; projectId: string; fieldId: string; optionId: string };

export const PATCH = withApiErrorHandling(
    requirePermission<Params>('pm_projects.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, UpdateCustomFieldOptionSchema);
        return jsonResponse(await updateCustomFieldOption(ctx, params.projectId, params.fieldId, params.optionId, input));
    }),
);

export const DELETE = withApiErrorHandling(
    requirePermission<Params>('pm_projects.edit', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await deleteCustomFieldOption(ctx, params.projectId, params.fieldId, params.optionId));
    }),
);
