/**
 * A project's custom-field rules for every work item type (GET), and one rule
 * set (PUT). (Islestone module A10b; Islestone's route of the same path, same
 * licensor.)
 *
 * Keys: reads take `pm_projects.view`; a change takes `pm_projects.edit`, as
 * the field's definition (Islestone's decision 112). The usecase asks the
 * module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { listProjectTypeFields, setProjectTypeField } from '@/app-layer/usecases/pm/field-set';
import { SetProjectTypeFieldSchema } from '@/app-layer/schemas/pm/work-config.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_projects.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await listProjectTypeFields(ctx, params.projectId));
    }),
);

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_projects.edit', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, SetProjectTypeFieldSchema);
        return jsonResponse(await setProjectTypeField(ctx, params.projectId, input));
    }),
);
