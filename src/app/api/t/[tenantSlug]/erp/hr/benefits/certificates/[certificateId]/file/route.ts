import { NextRequest } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { payResponse } from '@/lib/erp/pay-response';
import { readNoiCertificateFile, writeNoiCertificateFile } from '@/app-layer/usecases/erp/hr/benefits/certificate-file';

type Params = { tenantSlug: string; certificateId: string };

/** НОИ's file of a certificate, for the signer a live mandate names: what it still needs, and the ones written (P32.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { certificateId } = await params;
        return payResponse(await readNoiCertificateFile(ctx, certificateId));
    }),
);

/** Write the file of an approved certificate; the same content gives the same file again. */
export const POST = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { certificateId } = await params;
        return payResponse(await writeNoiCertificateFile(ctx, certificateId), 201);
    }),
);
