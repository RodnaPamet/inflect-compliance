/**
 * A work item type's built-in field rules: every configurable field with its
 * requirement (GET), and one rule set (PUT). (Islestone module A10b;
 * Islestone's route of the same path, same licensor.)
 *
 * Keys: reads take `pm_projects.view`; a change takes `pm_admin.manage`, as
 * the type itself (Islestone's decision 112). The usecase asks the module
 * gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { listTypeFields, setTypeField } from '@/app-layer/usecases/pm/field-set';
import { SetTypeFieldSchema } from '@/app-layer/schemas/pm/work-config.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; typeId: string }>('pm_projects.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await listTypeFields(ctx, params.typeId));
    }),
);

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; typeId: string }>('pm_admin.manage', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, SetTypeFieldSchema);
        return jsonResponse(await setTypeField(ctx, params.typeId, input));
    }),
);
