import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { readDeclaration } from '@/app-layer/usecases/erp/hr/declarations/views';

type Params = { tenantSlug: string; declarationId: string };

/** One declaration, its records, columns and attempts; the read goes on record (P24). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { declarationId } = await params;
        return payResponse(await readDeclaration(ctx, declarationId));
    }),
);
