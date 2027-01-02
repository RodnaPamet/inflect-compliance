import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { csvForLocale } from '@/lib/csv/format-csv';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { exporterLocale } from '@/lib/pdf/wording';
import { exportErpOvertimeBook } from '@/app-layer/usecases/erp/hr/payroll/overtime-book';
import { OvertimeBookExportQuery } from '@/app-layer/schemas/erp/labour-limits.schemas';

export const runtime = 'nodejs';

type Params = { tenantSlug: string };

/** The book as CSV or to print, or the year's report to print and file by hand; every download goes on record (P32.3). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, _c, ctx) => {
        const locale = exporterLocale(req);
        const { bookId, ...query } = OvertimeBookExportQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        const file = await exportErpOvertimeBook(ctx, bookId, query, locale);
        return new NextResponse(typeof file.body === 'string' ? csvForLocale(file.body, locale) : new Uint8Array(file.body), {
            headers: {
                'Content-Type': file.mimeType, 'Content-Disposition': contentDispositionHeader(file.fileName), 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
            },
        });
    }),
);
