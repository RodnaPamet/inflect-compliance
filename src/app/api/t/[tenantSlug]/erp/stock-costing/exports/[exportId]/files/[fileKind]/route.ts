import { Readable } from 'node:stream';
import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { readErpStockExportFile } from '@/app-layer/usecases/erp/costing/exports';
import type { StockExportKind } from '@/lib/erp/costing/export/contract';

type Params = { tenantSlug: string; exportId: string; fileKind: string };

/**
 * One file of a stock export, or its manifest (P26.3), byte for byte as it was
 * recorded. The usecase checks its hash first, serves an export nobody
 * released only to the people of these books, and audits the download. A file
 * may hold millions of rows, so it is streamed.
 */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (_req: NextRequest, { params }, ctx) => {
        const { exportId, fileKind } = await params;
        const file = await readErpStockExportFile(ctx, exportId, fileKind as StockExportKind | 'manifest');
        return new NextResponse(Readable.toWeb(file.stream) as ReadableStream, {
            status: 200,
            headers: {
                'Content-Type': file.mimeType,
                'Content-Disposition': contentDispositionHeader(file.fileName, 'attachment'),
                'Content-Length': String(file.byteLength),
                'Cache-Control': 'private, no-store',
                'X-Content-Type-Options': 'nosniff',
                'X-Stock-Export-File-Sha256': file.sha256,
            },
        });
    }),
);
