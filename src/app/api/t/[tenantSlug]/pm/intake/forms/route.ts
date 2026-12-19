/**
 * The PM module's intake forms (Islestone module A8; Islestone's route of the
 * same path, same licensor): the visible projects' forms (GET,
 * `pm_intake.view`; `?projectId=`, `?includeArchived=1`), and a new form
 * (POST, `pm_intake.manage`). The usecase asks the module gate and the key
 * again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { createIntakeForm, listIntakeForms } from '@/app-layer/usecases/pm/intake-form';
import { CreateIntakeFormSchema, IntakeFormListQuerySchema } from '@/app-layer/schemas/pm/intake.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_intake.view', async (req: NextRequest, _args, ctx) => {
        const q = IntakeFormListQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listIntakeForms(ctx, { projectId: q.projectId, includeArchived: q.includeArchived === '1' }));
    }),
);

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_intake.manage', async (req: NextRequest, _args, ctx) => {
        const input = await parseJsonBody(req, CreateIntakeFormSchema);
        return jsonResponse(await createIntakeForm(ctx, input), { status: 201 });
    }),
);
