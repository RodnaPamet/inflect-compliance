/**
 * "Add the Question type" (POST): a type with its field set (due date and
 * waiting on required, the answer shown), in one transaction. Nothing is
 * seeded. (Islestone module A10c; Islestone's route of the same path, same
 * licensor, its owner decision 116.) Key: `pm_admin.manage`, as types are;
 * the usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { addQuestionType } from '@/app-layer/usecases/pm/work-item-type';
import { AddQuestionTypeSchema } from '@/app-layer/schemas/pm/work-config.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_admin.manage', async (req: NextRequest, _args, ctx) => {
        const input = await parseJsonBody(req, AddQuestionTypeSchema);
        return jsonResponse(await addQuestionType(ctx, input), { status: 201 });
    }),
);
