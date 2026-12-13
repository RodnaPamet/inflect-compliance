import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { exporterLocale } from '@/lib/pdf/wording';
import { exportCrmImportRejects } from '@/app-layer/usecases/crm/imports';

/**
 * The rejected rows as CSV, with a reason code each, to fix and import again.
 * Cells are neutralised against spreadsheet formulas.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, importId: string }>('crm.import', async (req: NextRequest, { params }, ctx) => {
        const { filename, csv } = await exportCrmImportRejects(ctx, params.importId, { locale: exporterLocale(req) });
        return new NextResponse(csv, {
            status: 200,
            headers: {
                'Content-Type': 'text/csv; charset=utf-8',
                'Content-Disposition': contentDispositionHeader(filename),
            },
        });
    }),
);
