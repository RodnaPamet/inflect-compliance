import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { jsonResponse } from '@/lib/api-response';
import { readLeaveStatements, recordLeaveStatement } from '@/app-layer/usecases/erp/hr/leave-statements';
import { LeaveStatementBody } from '@/app-layer/schemas/erp/labour-limits.schemas';

type Params = { tenantSlug: string; employmentId: string };

/** What was stated about somebody's leave: service before, years brought in, postponements (P32.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { employmentId } = await params;
        return jsonResponse(await readLeaveStatements(ctx, employmentId));
    }),
);

/** State one of them. A change is the next record; none is rewritten (P32.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, { params }, ctx) => {
        const { employmentId } = await params;
        const body = LeaveStatementBody.parse(await req.json());
        const made = await recordLeaveStatement(ctx, employmentId, body);
        return jsonResponse(made, { status: made.replayed ? 200 : 201 });
    }),
);
