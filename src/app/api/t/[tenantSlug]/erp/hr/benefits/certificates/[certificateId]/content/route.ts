import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { readNoiCertificateContent } from '@/app-layer/usecases/erp/hr/benefits/certificates';

type Params = { tenantSlug: string; certificateId: string };

/** What a certificate says, for the signer a live mandate names; every read goes on record (P24.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { certificateId } = await params;
        return payResponse(await readNoiCertificateContent(ctx, certificateId));
    }),
);
