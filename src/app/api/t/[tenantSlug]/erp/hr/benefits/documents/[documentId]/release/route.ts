import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { releaseBenefitDocument } from '@/app-layer/usecases/erp/hr/benefits/documents';
import { BenefitVersionBody } from '@/app-layer/schemas/erp/benefits.schemas';

type Params = { tenantSlug: string; documentId: string };

/** The appeal is over: the note is certified after all (P24.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, { params }, ctx) => {
        const { documentId } = await params;
        return payResponse(await releaseBenefitDocument(ctx, documentId, BenefitVersionBody.parse(await req.json())));
    }),
);
