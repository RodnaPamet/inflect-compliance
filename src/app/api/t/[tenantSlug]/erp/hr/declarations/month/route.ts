import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { DeclarationMonthQuery } from '@/app-layer/schemas/erp/declarations.schemas';
import { readDeclarationMonth } from '@/app-layer/usecases/erp/hr/declarations/views';

type Params = { tenantSlug: string };

/** A month as payroll has it against what the authority accepted (P24). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, _args, ctx) => {
        return payResponse(await readDeclarationMonth(ctx, DeclarationMonthQuery.parse(Object.fromEntries(req.nextUrl.searchParams))));
    }),
);
