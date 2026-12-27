import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { holdBenefitDocument } from '@/app-layer/usecases/erp/hr/benefits/documents';
import { BenefitDocumentHoldBody } from '@/app-layer/schemas/erp/benefits.schemas';

type Params = { tenantSlug: string; documentId: string };

/** Wait with the certificate while the note is appealed (P24.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, { params }, ctx) => {
        const { documentId } = await params;
        return payResponse(await holdBenefitDocument(ctx, documentId, BenefitDocumentHoldBody.parse(await req.json())));
    }),
);
