import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { printErpSelfChargeProtocol } from '@/app-layer/usecases/erp/self-charge-protocols';
import { ErpDocumentPdfQuery } from '@/app-layer/schemas/erp/sales.schemas';

export const runtime = 'nodejs';

type Params = { tenantSlug: string; protocolId: string };

/** A self-charge protocol as a PDF, in Bulgarian or English. */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { protocolId } = await params;
        const { lang } = ErpDocumentPdfQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        const file = await printErpSelfChargeProtocol(ctx, protocolId, lang);
        return new NextResponse(new Uint8Array(file.bytes), {
            status: 200,
            headers: {
                'Content-Type': 'application/pdf',
                'Content-Disposition': contentDispositionHeader(file.fileName, 'inline'),
                'Content-Length': String(file.bytes.length),
                'Cache-Control': 'private, no-store',
                'X-Content-Type-Options': 'nosniff',
            },
        });
    }),
);
