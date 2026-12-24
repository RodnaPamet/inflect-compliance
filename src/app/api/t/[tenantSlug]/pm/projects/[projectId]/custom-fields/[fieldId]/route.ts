/**
 * One custom field: rename, archive or restore, and reorder (PATCH). A field
 * is never deleted: an archived field keeps its values. (Islestone module
 * A5a; Islestone's route of the same path, same licensor.)
 *
 * Keys: a project's fields are read under `pm_projects.view` and defined
 * under `pm_projects.edit` (A5a; Islestone's decision 58: members define
 * fields). The usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { updateCustomField } from '@/app-layer/usecases/pm/custom-field';
import { UpdateCustomFieldSchema } from '@/app-layer/schemas/pm/custom-field.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string; fieldId: string }>('pm_projects.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, UpdateCustomFieldSchema);
        return jsonResponse(await updateCustomField(ctx, params.projectId, params.fieldId, input));
    }),
);
