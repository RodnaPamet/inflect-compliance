/**
 * The time entries behind Time totals' filter as CSV (Islestone module A20d;
 * Islestone's route of the same name, same licensor; its owner decision 275):
 * `?from=&to=[&projectId=&userId=&billable=]`. `pm_time.view`; rates and
 * amounts only with `pm_time.rates`. At most 50,000 rows, 422
 * `TIME_EXPORT_TOO_LARGE` past that. The usecase asks the module gate and the
 * keys again, and audits the export.
 */
import { NextResponse, type NextRequest } from 'next/server';

import { withApiErrorHandling } from '@/lib/errors/api';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { exporterLocale } from '@/lib/pdf/wording';
import { requirePermission } from '@/lib/security/permission-middleware';
import { exportTimeEntries } from '@/app-layer/usecases/pm/time-totals';
import { TimeExportQuerySchema } from '@/app-layer/schemas/pm/billable-rate.schemas';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string }>('pm_time.view', async (req: NextRequest, _args, ctx) => {
        const filter = TimeExportQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
        const { filename, csv } = await exportTimeEntries(ctx, { filter, locale: exporterLocale(req) });
        return new NextResponse(csv, {
            status: 200,
            headers: {
                'Content-Type': 'text/csv; charset=utf-8',
                'Content-Disposition': contentDispositionHeader(filename),
                'Cache-Control': 'no-store',
                'X-Content-Type-Options': 'nosniff',
            },
        });
    }),
);
