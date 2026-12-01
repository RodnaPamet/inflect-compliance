import { NextRequest, NextResponse } from 'next/server';
import { exportEvidenceRequests } from '@/app-layer/usecases/audit-evidence-requests';
import { EvidenceRequestExportQuerySchema } from '@/lib/schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { csvForLocale, toCsv } from '@/lib/csv/format-csv';
import { exporterLocale } from '@/lib/pdf/wording';

/**
 * An audit's evidence requests as CSV (#6038, 9c), under `audits.view`;
 * drafts only for someone doing fieldwork. Cells are neutralised against
 * spreadsheet formulas.
 */
export const GET = withApiErrorHandling(
    requirePermission('audits.view', async (req: NextRequest, _routeArgs, ctx) => {
        const query = EvidenceRequestExportQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        const { rows } = await exportEvidenceRequests(ctx, query.auditId);
        return new NextResponse(csvForLocale(toCsv(rows), exporterLocale(req)), {
            status: 200,
            headers: {
                'Content-Type': 'text/csv; charset=utf-8',
                'Content-Disposition': contentDispositionHeader(`audit-${query.auditId}-evidence-requests.csv`),
            },
        });
    }),
);
