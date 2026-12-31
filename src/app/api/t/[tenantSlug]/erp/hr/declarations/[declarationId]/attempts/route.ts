import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { AttemptPrepareBody } from '@/app-layer/schemas/erp/declarations.schemas';
import { prepareDeclarationAttempts } from '@/app-layer/usecases/erp/hr/declarations/attempts';

type Params = { tenantSlug: string; declarationId: string };

/** Get an approved declaration ready to file; nothing leaves (P24). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_prepare', async (req: NextRequest, { params }, ctx) => {
        const { declarationId } = await params;
        const { commandId, ...input } = AttemptPrepareBody.parse(await req.json());
        const made = await prepareDeclarationAttempts(ctx, { ...input, declarationId, commandId: commandId ?? req.headers.get('idempotency-key') ?? '' });
        return payResponse(made, made.replayed ? 200 : 201);
    }),
);
