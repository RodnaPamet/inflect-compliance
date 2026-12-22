/**
 * One member's submitted or decided week with its entries, read-only
 * (Islestone module A20a; Islestone's route of the same path, same licensor; its
 * owner decision 266), and what the approver may do with it.
 * `pm_time.approve`; the usecase asks the module gate and the key again.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { getTimesheet } from '@/app-layer/usecases/pm/timesheet';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; timesheetId: string }>('pm_time.approve', async (_req: NextRequest, { params }, ctx) => jsonResponse(await getTimesheet(ctx, params.timesheetId))),
);
