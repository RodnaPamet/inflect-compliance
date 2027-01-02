import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { getErpActivityReportCsv } from '@/app-layer/usecases/erp/year-end/activity-reports';
import { ErpYearEndFileQuery } from '@/app-layer/schemas/erp/year-end.schemas';

type Params = { tenantSlug: string; bookId: string; reportId: string };

/** A worksheet as CSV, by the survey's codes, after its fingerprint is checked (P35). The download is audited. */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId, reportId } = await params;
        const { lang } = ErpYearEndFileQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        const file = await getErpActivityReportCsv(ctx, bookId, reportId, lang);
        return new NextResponse(new Uint8Array(file.bytes), {
            status: 200,
            headers: {
                'Content-Type': 'text/csv; charset=utf-8',
                'Content-Disposition': contentDispositionHeader(file.fileName, 'attachment'),
                'Content-Length': String(file.bytes.length),
                'Cache-Control': 'private, no-store',
                'X-Content-Type-Options': 'nosniff',
            },
        });
    }),
);
