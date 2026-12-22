import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { readErpSupplierBillFile } from '@/app-layer/usecases/erp/supplier-bills';

export const runtime = 'nodejs';

type Params = { tenantSlug: string; billId: string };

/**
 * The original supplier document as uploaded (P16.2), served only after its
 * SHA-256 checks against the bill and its scan allows it. Always an
 * attachment: the bytes are a file a supplier sent, never rendered inline.
 */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { billId } = await params;
        const file = await readErpSupplierBillFile(ctx, billId);
        return new NextResponse(new Uint8Array(file.bytes), {
            status: 200,
            headers: {
                'Content-Type': file.mimeType,
                'Content-Disposition': contentDispositionHeader(file.fileName, 'attachment'),
                'Content-Length': String(file.bytes.length),
                'Cache-Control': 'private, no-store',
                'X-Content-Type-Options': 'nosniff',
                'X-Bill-File-Sha256': file.sha256,
            },
        });
    }),
);
