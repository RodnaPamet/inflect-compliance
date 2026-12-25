/**
 * A filed status report as a PDF, in the reader's language (Islestone module
 * 7.4b). 409 `REPORT_NOT_FILED` for a draft. Audited by the usecase.
 *
 * Key: `pm_analytics.view`; the usecase asks the module gate and every key again,
 * and refuses anybody but a signed-in person.
 */
import { NextResponse, type NextRequest } from 'next/server';

import { exportStatusReportPdf } from '@/app-layer/usecases/pm/status-report-pdf';
import { withApiErrorHandling } from '@/lib/errors/api';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { exporterLocale } from '@/lib/pdf/wording';
import { requirePermission } from '@/lib/security/permission-middleware';

// PDFKit needs Node's streams and the fonts on disk.
export const runtime = 'nodejs';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; reportId: string }>('pm_analytics.view', async (req: NextRequest, { params }, ctx) => {
        const { filename, body } = await exportStatusReportPdf(ctx, params.reportId, exporterLocale(req));
        return new NextResponse(new Uint8Array(body), {
            status: 200,
            headers: {
                'Content-Type': 'application/pdf',
                'Content-Disposition': contentDispositionHeader(filename),
                'Content-Length': String(body.length),
                'Cache-Control': 'no-store',
                'X-Content-Type-Options': 'nosniff',
            },
        });
    }),
);
