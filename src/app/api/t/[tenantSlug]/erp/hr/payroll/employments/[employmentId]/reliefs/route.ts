import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { listErpReliefStatements, recordErpReliefStatement } from '@/app-layer/usecases/erp/hr/payroll/reliefs';
import { ReliefStatementBody } from '@/app-layer/schemas/erp/payroll.schemas';

type Params = { tenantSlug: string; employmentId: string };

/** What one person stated for monthly tax reliefs, each statement by month (P29). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { employmentId } = await params;
        return payResponse(await listErpReliefStatements(ctx, employmentId));
    }),
);

/** Record a person's statement from a month on (P29). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_prepare', async (req: NextRequest, { params }, ctx) => {
        const { employmentId } = await params;
        const body = ReliefStatementBody.parse(await req.json());
        const view = await recordErpReliefStatement(ctx, employmentId, body);
        return payResponse(view, view.replayed ? 200 : 201);
    }),
);
