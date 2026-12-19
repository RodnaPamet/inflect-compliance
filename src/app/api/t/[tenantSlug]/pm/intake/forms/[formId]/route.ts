/**
 * One PM intake form (Islestone module A8; Islestone's route of the same
 * path, same licensor): read it (GET, `pm_intake.view`), or rename, redefine,
 * publish, archive or restore it (PATCH, `pm_intake.manage`; a name or
 * definition change names its version in `If-Match`). The usecase asks the
 * module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getIntakeForm, updateIntakeForm } from '@/app-layer/usecases/pm/intake-form';
import { UpdateIntakeFormSchema } from '@/app-layer/schemas/pm/intake.schemas';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; formId: string }>('pm_intake.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getIntakeForm(ctx, params.formId));
    }),
);

export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; formId: string }>('pm_intake.manage', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, UpdateIntakeFormSchema);
        return jsonResponse(await updateIntakeForm(ctx, params.formId, input, expectedVersionFrom(req)));
    }),
);
