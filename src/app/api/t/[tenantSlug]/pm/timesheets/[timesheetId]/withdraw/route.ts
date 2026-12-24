/**
 * Take one's own submitted week back before it is decided (Islestone module A20a;
 * Islestone's route of the same path, same licensor; its owner decision 270):
 * WITHDRAWN, its entries open again. Another person's week is a 404. `If-Match`
 * optional.
 */
import type { NextRequest } from 'next/server';

import { jsonResponse } from '@/lib/api-response';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { withdrawTimesheet } from '@/app-layer/usecases/pm/timesheet';
import { expectedVersionFrom } from '@/lib/pm/if-match';

export const POST = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; timesheetId: string }>('pm_time.track', async (req: NextRequest, { params }, ctx) => jsonResponse(await withdrawTimesheet(ctx, params.timesheetId, expectedVersionFrom(req)))),
);
