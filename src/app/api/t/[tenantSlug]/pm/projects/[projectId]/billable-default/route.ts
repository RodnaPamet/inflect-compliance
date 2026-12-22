/**
 * Whether new time entries on a project are billable by default (Islestone
 * module A20b; Islestone's route of the same path, same licensor; its owner
 * decision 271): `pm_time.rates`; `If-Match` optional. Audited
 * `PROJECT_UPDATED`. Entries already recorded keep their own flag.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { setProjectBillableDefault } from '@/app-layer/usecases/pm/billable-rate';
import { ProjectBillableDefaultSchema } from '@/app-layer/schemas/pm/billable-rate.schemas';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { parseJsonBody } from '@/lib/validation/route';

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_time.rates', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, ProjectBillableDefaultSchema);
        return jsonResponse(await setProjectBillableDefault(ctx, params.projectId, input, expectedVersionFrom(req)));
    }),
);
