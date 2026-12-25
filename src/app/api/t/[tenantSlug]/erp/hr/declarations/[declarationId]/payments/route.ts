import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { DeclarationPaymentsBody } from '@/app-layer/schemas/erp/declaration-payments.schemas';
import { proposeDeclarationPayments, readDeclarationPaymentsOf } from '@/app-layer/usecases/erp/hr/declarations/payments';

type Params = { tenantSlug: string; declarationId: string };

/** What the declaration's month owes and what stands to be paid for it; the usecase asks the treasury key too (P24). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { declarationId } = await params;
        return payResponse(await readDeclarationPaymentsOf(ctx, declarationId));
    }),
);

/** Propose what it owes and nothing carries yet; the usecase asks payroll, bank and treasury (P24). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, { params }, ctx) => {
        const { declarationId } = await params;
        const { commandId, ...input } = DeclarationPaymentsBody.parse(await req.json());
        const done = await proposeDeclarationPayments(ctx, declarationId, { ...input, commandId: commandId ?? req.headers.get('idempotency-key') ?? '' });
        return payResponse(done, done.results.some((r) => r.outcome === 'PROPOSED') ? 201 : 200);
    }),
);
