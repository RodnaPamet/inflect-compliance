import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { discardNoiCertificate } from '@/app-layer/usecases/erp/hr/benefits/certificates';
import { NoiCertificateDiscardBody } from '@/app-layer/schemas/erp/benefits.schemas';

type Params = { tenantSlug: string; certificateId: string };

/** Put a certificate aside before anybody tried to file it (P24.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>({ keys: ['erp_hr.manage', 'erp_hr.approve'], mode: 'any' }, async (req: NextRequest, { params }, ctx) => {
        const { certificateId } = await params;
        return payResponse(await discardNoiCertificate(ctx, certificateId, NoiCertificateDiscardBody.parse(await req.json())));
    }),
);
