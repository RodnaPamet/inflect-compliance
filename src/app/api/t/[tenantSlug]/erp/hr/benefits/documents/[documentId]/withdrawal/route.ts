import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { withdrawBenefitDocument } from '@/app-layer/usecases/erp/hr/benefits/documents';
import { BenefitDocumentWithdrawalBody } from '@/app-layer/schemas/erp/benefits.schemas';

type Params = { tenantSlug: string; documentId: string };

/** The note was annulled, reissued or recorded in error (P24.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, { params }, ctx) => {
        const { documentId } = await params;
        return payResponse(await withdrawBenefitDocument(ctx, documentId, BenefitDocumentWithdrawalBody.parse(await req.json())));
    }),
);
