import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { DisputeOpenBody, DisputesQuery } from '@/app-layer/schemas/erp/declaration-payments.schemas';
import { listDeclarationDisputes, openDeclarationDispute } from '@/app-layer/usecases/erp/hr/declarations/disputes';

type Params = { tenantSlug: string };

/** The months of a book whose filing is or was in doubt (P24). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, _args, ctx) =>
        payResponse(await listDeclarationDisputes(ctx, DisputesQuery.parse(Object.fromEntries(new URL(req.url).searchParams))))),
);

/** Say that a month's filing is in doubt: nothing it owes is paid until somebody else closes it (P24). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_prepare', async (req: NextRequest, _args, ctx) => {
        const done = await openDeclarationDispute(ctx, DisputeOpenBody.parse(await req.json()));
        return payResponse(done, done.replayed ? 200 : 201);
    }),
);
