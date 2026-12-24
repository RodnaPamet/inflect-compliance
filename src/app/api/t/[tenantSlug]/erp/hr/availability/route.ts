import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { readTeamAvailability } from '@/app-layer/usecases/erp/hr/availability';
import { ErpAvailabilityQuery } from '@/app-layer/schemas/erp/hr-absences.schemas';

/** When the caller's people are away: dates, never a reason (P22.3). */
export const GET = withApiErrorHandling(
    requirePermission('erp_hr.team_view', async (req: NextRequest, _args, ctx) => {
        const query = ErpAvailabilityQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await readTeamAvailability(ctx, query));
    }),
);
