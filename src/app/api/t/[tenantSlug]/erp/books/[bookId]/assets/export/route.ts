import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { csvForLocale } from '@/lib/csv/format-csv';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { exporterLocale } from '@/lib/pdf/wording';
import { exportErpAssetRegister } from '@/app-layer/usecases/erp/assets/reads';
import { ErpAssetExportQuery } from '@/app-layer/schemas/erp/assets.schemas';

type Params = { tenantSlug: string; bookId: string };

/** The register at a month's end as CSV, one row per component, cells neutralised against formulas (P18.1). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_accounting.view', async (req: NextRequest, { params }, ctx) => {
        const { bookId } = await params;
        const query = ErpAssetExportQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        const { csv, filename } = await exportErpAssetRegister(ctx, bookId, query);
        return new NextResponse(csvForLocale(csv, exporterLocale(req)), {
            status: 200,
            headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': contentDispositionHeader(filename) },
        });
    }),
);
