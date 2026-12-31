import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { listErpPayrollProfiles, proposeErpPayrollProfile } from '@/app-layer/usecases/erp/hr/payroll/profiles';
import { PayrollBookQuery, PayrollProfileBody } from '@/app-layer/schemas/erp/payroll.schemas';

type Params = { tenantSlug: string };

/** The employer's own values, the latest first (P23). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, _c, ctx) => {
        const { bookId } = PayrollBookQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        return payResponse(await listErpPayrollProfiles(ctx, bookId));
    }),
);

/** Propose the employer's values from a month on; the same command replays (P23). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_prepare', async (req: NextRequest, _c, ctx) => {
        const { bookId, commandId, ...input } = PayrollProfileBody.parse(await req.json());
        const profile = await proposeErpPayrollProfile(ctx, bookId, { ...input, commandId: commandId ?? req.headers.get('idempotency-key') ?? '' });
        return payResponse(profile, profile.replayed ? 200 : 201);
    }),
);
