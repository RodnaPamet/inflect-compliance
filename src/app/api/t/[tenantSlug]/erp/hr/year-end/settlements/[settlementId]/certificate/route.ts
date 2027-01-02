import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { getIncomeCertificate } from '@/app-layer/usecases/erp/hr/year-end/views';

export const runtime = 'nodejs';

type Params = { tenantSlug: string; settlementId: string };

/** The certificate of income from employment as a PDF, in Bulgarian as its form is (ЗДДФЛ чл. 45, ал. 1; P32.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (_req: NextRequest, { params }, ctx) => {
        const { settlementId } = await params;
        const file = await getIncomeCertificate(ctx, settlementId);
        return new NextResponse(new Uint8Array(file.bytes), {
            status: 200,
            headers: {
                'Content-Type': 'application/pdf',
                'Content-Disposition': contentDispositionHeader(file.fileName),
                'Content-Length': String(file.bytes.length),
                'Cache-Control': 'private, no-store',
                'X-Content-Type-Options': 'nosniff',
            },
        });
    }),
);
