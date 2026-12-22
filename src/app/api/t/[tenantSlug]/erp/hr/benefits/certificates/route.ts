import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { listNoiCertificates } from '@/app-layer/usecases/erp/hr/benefits/certificates';
import { NoiCertificateListQuery } from '@/app-layer/schemas/erp/benefits.schemas';

type Params = { tenantSlug: string };

/** Certificates by step and answer, never what they say (P24.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, _c, ctx) => {
        return payResponse(await listNoiCertificates(ctx, NoiCertificateListQuery.parse(Object.fromEntries(req.nextUrl.searchParams))));
    }),
);
