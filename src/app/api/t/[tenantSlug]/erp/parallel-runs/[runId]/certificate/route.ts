import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { getErpParallelCertificate } from '@/app-layer/usecases/erp/cutover/parallel-certificate';

type Params = { tenantSlug: string; runId: string };

/** The certificate of a signed trial month, as the file a person carries to the live workspace (P27.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { runId } = await params;
        const { certificate, certificateHash, seal } = await getErpParallelCertificate(ctx, runId);
        return new NextResponse(JSON.stringify({ certificate, certificateHash, seal }, null, 2), {
            headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Content-Disposition': contentDispositionHeader(`trial-month-${certificate.periodCode}.json`, 'attachment'),
                'Cache-Control': 'private, no-store',
                'X-Content-Type-Options': 'nosniff',
            },
        });
    }),
);
