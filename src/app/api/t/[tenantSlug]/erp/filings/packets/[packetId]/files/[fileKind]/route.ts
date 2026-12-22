import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { readErpFilingFile } from '@/app-layer/usecases/erp/filing/packets';

type Params = { tenantSlug: string; packetId: string; fileKind: string };

/**
 * One file of a packet (P19), byte for byte as frozen, after its hashes are
 * checked. The usecase serves it only to a person who prepares, approves or
 * files, and audits the download.
 */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { packetId, fileKind } = await params;
        const file = await readErpFilingFile(ctx, packetId, fileKind);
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
