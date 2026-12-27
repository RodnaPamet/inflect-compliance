import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { prepareNoiCertificate } from '@/app-layer/usecases/erp/hr/benefits/certificates';
import { NoiCertificateBody } from '@/app-layer/schemas/erp/benefits.schemas';

type Params = { tenantSlug: string; documentId: string };

/** Prepare the certificate the document needs next; the same command replays (P24.2). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, { params }, ctx) => {
        const { documentId } = await params;
        const { commandId, ...input } = NoiCertificateBody.parse(await req.json());
        const c = await prepareNoiCertificate(ctx, documentId, { ...input, commandId: commandId ?? req.headers.get('idempotency-key') ?? '' });
        return payResponse(c, c.replayed ? 200 : 201);
    }),
);
