/**
 * Approve a member's submitted week (Islestone module A20a; Islestone's route of
 * the same path, same licensor; its owner decisions 256 and 269): whoever holds
 * `pm_time.approve`, a signed-in person, never on their own week (an audited 403
 * `OWN_TIMESHEET`). `If-Match` optional.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { approveTimesheet } from '@/app-layer/usecases/pm/timesheet';
import { expectedVersionFrom } from '@/lib/pm/if-match';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; timesheetId: string }>('pm_time.approve', async (req: NextRequest, { params }, ctx) => jsonResponse(await approveTimesheet(ctx, params.timesheetId, expectedVersionFrom(req)))),
);
