import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { readPayRunDeclarationSource } from '@/app-layer/usecases/erp/hr/payroll/shared-totals';

type Params = { tenantSlug: string; runId: string };

/** The figures an approved run's declarations are filled from; nothing is filed (P23). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { runId } = await params;
        return payResponse(await readPayRunDeclarationSource(ctx, runId));
    }),
);
