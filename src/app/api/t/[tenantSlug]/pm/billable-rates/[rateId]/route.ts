/**
 * Remove a billable rate whose date has not come (Islestone module A20b;
 * Islestone's route of the same path, same licensor; its owner decision 273):
 * `pm_time.rates`; 409 `RATE_IN_FORCE` once it has applied. Audited
 * `BILLABLE_RATE_REMOVED`.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { removeBillableRate } from '@/app-layer/usecases/pm/billable-rate';

export const DELETE = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; rateId: string }>('pm_time.rates', async (_req: NextRequest, { params }, ctx) => {
        await removeBillableRate(ctx, params.rateId);
        return jsonResponse({ deleted: true });
    }),
);
