import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { listEmploymentEvents } from '@/app-layer/usecases/erp/hr/events';
import { HrEventListQuery } from '@/app-layer/schemas/erp/hr-events.schemas';

type Params = { tenantSlug: string };

/** The Employment Register events of the workspace, by deadline (P22.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, _route, ctx) => {
        const query = HrEventListQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return jsonResponse(await listEmploymentEvents(ctx, query));
    }),
);
