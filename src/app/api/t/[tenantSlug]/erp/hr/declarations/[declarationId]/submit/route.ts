import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { DeclarationSubmitBody } from '@/app-layer/schemas/erp/declarations.schemas';
import { submitDeclaration } from '@/app-layer/usecases/erp/hr/declarations/declarations';

type Params = { tenantSlug: string; declarationId: string };

/** Hand a declaration to somebody else to approve (P24). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_prepare', async (req: NextRequest, { params }, ctx) => {
        const { declarationId } = await params;
        return payResponse(await submitDeclaration(ctx, declarationId, DeclarationSubmitBody.parse(await req.json())));
    }),
);
