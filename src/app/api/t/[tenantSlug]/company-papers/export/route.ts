import { NextRequest, NextResponse } from 'next/server';

import { exportCompanyPapers } from '@/app-layer/usecases/company-papers-export';
import { csvForLocale, toCsv } from '@/lib/csv/format-csv';
import { withApiErrorHandling } from '@/lib/errors/api';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { exporterLocale } from '@/lib/pdf/wording';
import { requirePermission } from '@/lib/security/permission-middleware';

/** The list as a CSV file in the reader's language, each row saying what it does not prove. */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('tasks.view', async (req: NextRequest, _routeArgs, ctx) => {
        const locale = exporterLocale(req);
        const { rows, day } = await exportCompanyPapers(ctx, locale);
        return new NextResponse(csvForLocale(toCsv(rows), locale), {
            status: 200,
            headers: {
                'Content-Type': 'text/csv; charset=utf-8',
                'Content-Disposition': contentDispositionHeader(`company-papers-${day}.csv`),
            },
        });
    }),
);
