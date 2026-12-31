import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { CertificateAttemptBody } from '@/app-layer/schemas/erp/declarations.schemas';
import { prepareCertificateAttempt } from '@/app-layer/usecases/erp/hr/declarations/attempts';
import { listCertificateAttempts } from '@/app-layer/usecases/erp/hr/declarations/views';

type Params = { tenantSlug: string; certificateId: string };

/** Every try at filing a certificate (P24). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (_req: NextRequest, { params }, ctx) => {
        const { certificateId } = await params;
        return payResponse(await listCertificateAttempts(ctx, certificateId));
    }),
);

/** Get an approved certificate ready to file, by its named signer; nothing leaves (P24). */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.manage', async (req: NextRequest, { params }, ctx) => {
        const { certificateId } = await params;
        const { commandId, ...input } = CertificateAttemptBody.parse(await req.json());
        const made = await prepareCertificateAttempt(ctx, { ...input, certificateId, commandId: commandId ?? req.headers.get('idempotency-key') ?? '' });
        return payResponse(made, made.replayed ? 200 : 201);
    }),
);
