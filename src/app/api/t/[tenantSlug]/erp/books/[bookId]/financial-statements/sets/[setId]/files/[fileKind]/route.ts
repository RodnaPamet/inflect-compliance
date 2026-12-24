import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { readErpStatementFile } from '@/app-layer/usecases/erp/statements/drilldown';
import { ErpStatementFileKind, ErpStatementFileQuery } from '@/app-layer/schemas/erp/statements.schemas';

type Params = { tenantSlug: string; bookId: string; setId: string; fileKind: string };

/** A stored set as CSV or JSON, after its fingerprint is checked (P18.3). The download is audited. */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId, setId, fileKind } = await params;
        const { lang } = ErpStatementFileQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        const file = await readErpStatementFile(ctx, bookId, setId, ErpStatementFileKind.parse(fileKind), lang);
        return new NextResponse(new Uint8Array(file.bytes), {
            status: 200,
            headers: {
                'Content-Type': file.contentType,
                'Content-Disposition': contentDispositionHeader(file.fileName, 'attachment'),
                'Content-Length': String(file.bytes.length),
                'Cache-Control': 'private, no-store',
                'X-Content-Type-Options': 'nosniff',
                'X-Statements-File-Sha256': file.sha256,
            },
        });
    }),
);
