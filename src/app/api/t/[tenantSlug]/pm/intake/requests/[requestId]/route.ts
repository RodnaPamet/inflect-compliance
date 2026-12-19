/**
 * One PM intake request (Islestone module A8; Islestone's route of the same
 * path, same licensor): read it (GET, `pm_intake.view`), or change a new or
 * snoozed request's title or text (PATCH, `pm_intake.triage`, `If-Match`
 * required).
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { editIntakeRequest, getIntakeRequest } from '@/app-layer/usecases/pm/intake-request';
import { EditIntakeRequestSchema } from '@/app-layer/schemas/pm/intake.schemas';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { parseJsonBody } from '@/lib/validation/route';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; requestId: string }>('pm_intake.view', async (_req: NextRequest, { params }, ctx) => {
        return jsonResponse(await getIntakeRequest(ctx, params.requestId));
    }),
);

export const PATCH = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; requestId: string }>('pm_intake.triage', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, EditIntakeRequestSchema);
        return jsonResponse(await editIntakeRequest(ctx, params.requestId, input, expectedVersionFrom(req)));
    }),
);
