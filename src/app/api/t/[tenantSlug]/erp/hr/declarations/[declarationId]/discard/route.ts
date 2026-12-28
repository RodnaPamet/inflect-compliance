import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { DeclarationDiscardBody } from '@/app-layer/schemas/erp/declarations.schemas';
import { discardDeclaration } from '@/app-layer/usecases/erp/hr/declarations/declarations';

type Params = { tenantSlug: string; declarationId: string };

/** Put a declaration aside, by whoever prepares or approves payroll (P24). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, { params }, ctx) => {
        const { declarationId } = await params;
        return payResponse(await discardDeclaration(ctx, declarationId, DeclarationDiscardBody.parse(await req.json())));
    }),
);
