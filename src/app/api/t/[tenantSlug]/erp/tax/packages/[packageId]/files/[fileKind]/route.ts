import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { readErpTaxFile } from '@/app-layer/usecases/erp/tax-packages';

type Params = { tenantSlug: string; packageId: string; fileKind: string };

/**
 * One generated file (P17.2), byte for byte as frozen, after its SHA-256 is
 * checked. The usecase serves it only to a person who prepares, approves or
 * files returns, and audits the download.
 */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { packageId, fileKind } = await params;
        const file = await readErpTaxFile(ctx, packageId, fileKind);
        return new NextResponse(new Uint8Array(file.bytes), {
            status: 200,
            headers: {
                'Content-Type': 'application/octet-stream',
                'Content-Disposition': contentDispositionHeader(file.fileName, 'attachment'),
                'Content-Length': String(file.bytes.length),
                'Cache-Control': 'private, no-store',
                'X-Content-Type-Options': 'nosniff',
                'X-Tax-File-Sha256': file.sha256,
            },
        });
    }),
);
