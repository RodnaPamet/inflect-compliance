import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { DeclarationFileBody } from '@/app-layer/schemas/erp/declarations.schemas';
import { writeDeclarationFile } from '@/app-layer/usecases/erp/hr/declarations/files';

type Params = { tenantSlug: string; declarationId: string };

/** Write an approved form as the file НАП's program reads, or find the one written before (P32). Nothing is sent. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.payroll_prepare', async (req: NextRequest, { params }, ctx) => {
        const { declarationId } = await params;
        return payResponse(await writeDeclarationFile(ctx, declarationId, DeclarationFileBody.parse(await req.json()).form));
    }),
);
