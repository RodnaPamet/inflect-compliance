import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { DeclarationNameBody } from '@/app-layer/schemas/erp/declarations.schemas';
import { readDeclarationName, saveDeclarationName } from '@/app-layer/usecases/erp/hr/declarations/details';

type Params = { tenantSlug: string; employmentId: string };

/** How a person's name is written on the forms, when somebody recorded it (P24). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { employmentId } = await params;
        return payResponse({ name: await readDeclarationName(ctx, employmentId) });
    }),
);

/** Record it (P24). */
export const PUT = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_prepare', async (req: NextRequest, { params }, ctx) => {
        const { employmentId } = await params;
        return payResponse(await saveDeclarationName(ctx, employmentId, DeclarationNameBody.parse(await req.json())));
    }),
);
