import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { submitNoiCertificate } from '@/app-layer/usecases/erp/hr/benefits/certificates';
import { BenefitVersionBody } from '@/app-layer/schemas/erp/benefits.schemas';

type Params = { tenantSlug: string; certificateId: string };

/** Ask somebody else to approve a certificate (P24.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, { params }, ctx) => {
        const { certificateId } = await params;
        return payResponse(await submitNoiCertificate(ctx, certificateId, BenefitVersionBody.parse(await req.json())));
    }),
);
