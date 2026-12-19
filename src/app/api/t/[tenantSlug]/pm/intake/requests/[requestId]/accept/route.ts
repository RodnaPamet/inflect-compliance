/**
 * Accept a PM intake request: create its work item and mark it, in one
 * transaction (POST, `pm_intake.triage`; the usecase also asks
 * `pm_work_items.create`; `If-Match` required). Islestone module A8;
 * Islestone's route of the same path, same licensor.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { acceptIntakeRequest } from '@/app-layer/usecases/pm/intake-request';
import { AcceptIntakeRequestSchema } from '@/app-layer/schemas/pm/intake.schemas';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; requestId: string }>('pm_intake.triage', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, AcceptIntakeRequestSchema);
        return jsonResponse(await acceptIntakeRequest(ctx, params.requestId, input, expectedVersionFrom(req)));
    }),
);
