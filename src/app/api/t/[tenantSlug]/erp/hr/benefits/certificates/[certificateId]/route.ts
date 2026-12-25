import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { readNoiCertificate } from '@/app-layer/usecases/erp/hr/benefits/certificates';

type Params = { tenantSlug: string; certificateId: string };

/** One certificate: its step, warnings and answer (P24.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { certificateId } = await params;
        return payResponse(await readNoiCertificate(ctx, certificateId));
    }),
);
