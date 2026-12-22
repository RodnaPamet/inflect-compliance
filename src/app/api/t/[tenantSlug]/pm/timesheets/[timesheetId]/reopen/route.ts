/**
 * Reopen a member's approved week with an explanation (Islestone module A20a;
 * Islestone's route of the same path, same licensor; its owner decision 270):
 * RETURNED again, its entries open, audited and told to its person. Whoever holds
 * `pm_time.approve`, a signed-in person, never on their own week. `If-Match`
 * optional.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { reopenTimesheet } from '@/app-layer/usecases/pm/timesheet';
import { TimesheetExplanationSchema } from '@/app-layer/schemas/pm/timesheet.schemas';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; timesheetId: string }>('pm_time.approve', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, TimesheetExplanationSchema);
        return jsonResponse(await reopenTimesheet(ctx, params.timesheetId, input, expectedVersionFrom(req)));
    }),
);
