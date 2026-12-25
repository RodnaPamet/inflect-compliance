import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { addErpPayComponent, listErpPayComponents } from '@/app-layer/usecases/erp/hr/payroll/components';
import { PayComponentBody } from '@/app-layer/schemas/erp/payroll.schemas';

type Params = { tenantSlug: string; employmentId: string };

/** One person's allowances, benefits and deductions (P23). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { employmentId } = await params;
        return payResponse(await listErpPayComponents(ctx, employmentId));
    }),
);

/** Add an allowance, a benefit or a deduction; the same command replays (P23). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_prepare', async (req: NextRequest, { params }, ctx) => {
        const { employmentId } = await params;
        const { commandId, ...input } = PayComponentBody.parse(await req.json());
        const component = await addErpPayComponent(ctx, employmentId, { ...input, commandId: commandId ?? req.headers.get('idempotency-key') ?? '' });
        return payResponse(component, component.replayed ? 200 : 201);
    }),
);
