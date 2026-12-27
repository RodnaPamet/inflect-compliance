import { NextRequest, NextResponse } from 'next/server';
import { exportDatasetRefusals } from '@/app-layer/usecases/audit-dataset-import';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { UTF8_BOM, toCsv } from '@/lib/csv/format-csv';
import { exporterLocale } from '@/lib/pdf/wording';

/** The refused rows as CSV, in the reader's language (Infleqt Audit 6b). Cells are neutralised against spreadsheet formulas. */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; datasetId: string }>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { datasetId } = await params;
        const locale = exporterLocale(req);
        const { rows } = await exportDatasetRefusals(ctx, datasetId, locale);
        // Its values are Cyrillic whatever language it is read in, so Excel is always told the encoding.
        return new NextResponse(UTF8_BOM + toCsv(rows), {
            status: 200,
            headers: {
                'Content-Type': 'text/csv; charset=utf-8',
                'Content-Disposition': contentDispositionHeader(`client-data-${datasetId}-refused-rows.csv`),
            },
        });
    }),
);
