import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { DeclarationPrepareBody, DeclarationsQuerySchema } from '@/app-layer/schemas/erp/declarations.schemas';
import { prepareDeclaration } from '@/app-layer/usecases/erp/hr/declarations/declarations';
import { listDeclarations } from '@/app-layer/usecases/erp/hr/declarations/views';

type Params = { tenantSlug: string };

/** An employer's declarations 1 and 6, the latest month first (P24). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, _args, ctx) => {
        return payResponse(await listDeclarations(ctx, DeclarationsQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams))));
    }),
);

/** Work a month out against what was accepted before, and freeze what is left to declare (P24). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_prepare', async (req: NextRequest, _args, ctx) => {
        const { commandId, ...input } = DeclarationPrepareBody.parse(await req.json());
        const made = await prepareDeclaration(ctx, { ...input, commandId: commandId ?? req.headers.get('idempotency-key') ?? '' });
        return payResponse(made, made.replayed ? 200 : 201);
    }),
);
