/**
 * Return a member's submitted week with an explanation (Islestone module A20a;
 * Islestone's route of the same path, same licensor; its owner decisions 256, 269
 * and 270): its entries open again, and its person is told, never the
 * explanation's text. Whoever holds `pm_time.approve`, a signed-in person, never
 * on their own week. `If-Match` optional.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { returnTimesheet } from '@/app-layer/usecases/pm/timesheet';
import { TimesheetExplanationSchema } from '@/app-layer/schemas/pm/timesheet.schemas';
import { expectedVersionFrom } from '@/lib/pm/if-match';
import { parseJsonBody } from '@/lib/validation/route';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; timesheetId: string }>('pm_time.approve', async (req: NextRequest, { params }, ctx) => {
        const input = await parseJsonBody(req, TimesheetExplanationSchema);
        return jsonResponse(await returnTimesheet(ctx, params.timesheetId, input, expectedVersionFrom(req)));
    }),
);
