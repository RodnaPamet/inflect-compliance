import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { prepareNoiChangeCertificate } from '@/app-layer/usecases/erp/hr/benefits/certificates';
import { BenefitChangeCertificateBody } from '@/app-layer/schemas/erp/benefits.schemas';

type Params = { tenantSlug: string; documentId: string; changeId: string };

/** Prepare the certificate of a change; the same command replays (P32.1). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, { params }, ctx) => {
        const { documentId, changeId } = await params;
        const { commandId, ...input } = BenefitChangeCertificateBody.parse(await req.json());
        const c = await prepareNoiChangeCertificate(ctx, documentId, changeId, { ...input, commandId: commandId ?? req.headers.get('idempotency-key') ?? '' });
        return payResponse(c, c.replayed ? 200 : 201);
    }),
);
