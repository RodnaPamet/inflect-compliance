import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { listErpOvertimeAgreements, proposeErpOvertimeAgreement } from '@/app-layer/usecases/erp/hr/payroll/overtime-agreements';
import { PayrollBookQuery } from '@/app-layer/schemas/erp/payroll.schemas';
import { OvertimeAgreementBody } from '@/app-layer/schemas/erp/labour-limits.schemas';

type Params = { tenantSlug: string };

/** The yearly overtime a collective agreement allows, the latest first (P32.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, _c, ctx) => {
        const { bookId } = PayrollBookQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return payResponse(await listErpOvertimeAgreements(ctx, bookId));
    }),
);

/** Propose the hours from a year on. Somebody else decides them (P32.3). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_prepare', async (req: NextRequest, _c, ctx) => {
        const { bookId, ...input } = OvertimeAgreementBody.parse(await req.json());
        const made = await proposeErpOvertimeAgreement(ctx, bookId, input);
        return payResponse(made, made.replayed ? 200 : 201);
    }),
);
