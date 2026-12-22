/**
 * A project's billable rate from a date (Islestone module A20b; Islestone's
 * route of the same path, same licensor; its owner decisions 272 and 273):
 * `pm_time.rates`; a date's row is replaced; a live project, archived ones
 * included. Audited `BILLABLE_RATE_SET`.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { setProjectRate } from '@/app-layer/usecases/pm/billable-rate';
import { SetBillableRateSchema } from '@/app-layer/schemas/pm/billable-rate.schemas';
import { parseJsonBody } from '@/lib/validation/route';

export const PUT = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; projectId: string }>('pm_time.rates', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, SetBillableRateSchema);
        return jsonResponse(await setProjectRate(ctx, params.projectId, input));
    }),
);
