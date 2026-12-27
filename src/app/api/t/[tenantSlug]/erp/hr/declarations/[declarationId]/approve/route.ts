import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { DeclarationApproveBody } from '@/app-layer/schemas/erp/declarations.schemas';
import { approveDeclaration } from '@/app-layer/usecases/erp/hr/declarations/declarations';

type Params = { tenantSlug: string; declarationId: string };

/** Approve the exact figures shown, prepared by somebody else (P24). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_approve', async (req: NextRequest, { params }, ctx) => {
        const { declarationId } = await params;
        return payResponse(await approveDeclaration(ctx, declarationId, DeclarationApproveBody.parse(await req.json())));
    }),
);
