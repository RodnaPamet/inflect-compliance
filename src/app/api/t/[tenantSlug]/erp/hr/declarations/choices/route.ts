import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { DeclarationBookQuery } from '@/app-layer/schemas/erp/declarations.schemas';
import { readFilingChoices } from '@/app-layer/usecases/erp/hr/declarations/choices';

type Params = { tenantSlug: string };

/** Whose authority a declaration is filed under, and who may answer for it (P24). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_prepare', async (req: NextRequest, _args, ctx) => {
        return payResponse(await readFilingChoices(ctx, DeclarationBookQuery.parse(Object.fromEntries(req.nextUrl.searchParams)).bookId));
    }),
);
