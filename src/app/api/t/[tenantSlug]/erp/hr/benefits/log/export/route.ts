import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { csvForLocale } from '@/lib/csv/format-csv';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { exporterLocale } from '@/lib/pdf/wording';
import { exportBenefitPaperLog } from '@/app-layer/usecases/erp/hr/benefits/changes';
import { BenefitPaperLogQuery } from '@/app-layer/schemas/erp/benefits.schemas';

type Params = { tenantSlug: string };

/** The same log as a file, for the employer's own archive (P32.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, _c, ctx) => {
        const locale = exporterLocale(req);
        const { csv, filename } = await exportBenefitPaperLog(ctx, BenefitPaperLogQuery.parse(Object.fromEntries(req.nextUrl.searchParams)), locale);
        return new NextResponse(csvForLocale(csv, locale), {
            headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': contentDispositionHeader(filename), 'Cache-Control': 'private, no-store' },
        });
    }),
);
