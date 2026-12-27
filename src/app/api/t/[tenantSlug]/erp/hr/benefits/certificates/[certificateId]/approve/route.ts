import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { approveNoiCertificate } from '@/app-layer/usecases/erp/hr/benefits/certificates';
import { NoiCertificateApprovalBody } from '@/app-layer/schemas/erp/benefits.schemas';

type Params = { tenantSlug: string; certificateId: string };

/** Approve the certificate shown, by its hash and with every warning accepted (P24.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.approve', async (req: NextRequest, { params }, ctx) => {
        const { certificateId } = await params;
        return payResponse(await approveNoiCertificate(ctx, certificateId, NoiCertificateApprovalBody.parse(await req.json())));
    }),
);
