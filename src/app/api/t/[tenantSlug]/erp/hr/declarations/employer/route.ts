import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { DeclarationBookQuery, DeclarationEmployerBody } from '@/app-layer/schemas/erp/declarations.schemas';
import { readDeclarationEmployer, saveDeclarationEmployer } from '@/app-layer/usecases/erp/hr/declarations/details';

type Params = { tenantSlug: string };

/** What declarations need about an employer (P24). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, _args, ctx) => {
        return payResponse(await readDeclarationEmployer(ctx, DeclarationBookQuery.parse(Object.fromEntries(req.nextUrl.searchParams)).bookId));
    }),
);

/** Record it (P24). */
export const PUT = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_prepare', async (req: NextRequest, _args, ctx) => {
        const { bookId, ...input } = DeclarationEmployerBody.parse(await req.json());
        return payResponse(await saveDeclarationEmployer(ctx, bookId, input));
    }),
);
