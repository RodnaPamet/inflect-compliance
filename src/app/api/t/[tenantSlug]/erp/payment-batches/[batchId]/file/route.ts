import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { exportErpPaymentFile } from '@/app-layer/usecases/erp/payment-dispatch';

type Params = { tenantSlug: string; batchId: string };

/**
 * The bank file of a released batch: a TEST file, the same bytes every time.
 * 409 `ERP_PAYMENT_FILE_ALTERED` when the stored rows no longer give the file
 * that was released.
 */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp.treasury_view', async (_req: NextRequest, { params }, ctx) => {
        const { batchId } = await params;
        const { filename, body, sha256 } = await exportErpPaymentFile(ctx, batchId);
        return new NextResponse(body, {
            status: 200,
            headers: {
                'Content-Type': 'application/xml; charset=utf-8',
                'Content-Disposition': contentDispositionHeader(filename),
                'X-Content-Type-Options': 'nosniff',
                'Cache-Control': 'no-store',
                'X-Content-Sha256': sha256,
            },
        });
    }),
);
