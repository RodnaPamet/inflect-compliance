import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { exportDeclarationFile } from '@/app-layer/usecases/erp/hr/declarations/views';

type Params = { tenantSlug: string; declarationId: string };

/** НАП's own file: refused by name while its layout cannot be checked (P24). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { declarationId } = await params;
        return payResponse(await exportDeclarationFile(ctx, declarationId));
    }),
);
