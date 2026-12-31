/**
 * A completed PM checklist record as a PDF, in the reader's language (Islestone
 * module A33d; Islestone's sub-phase 4.5c, same licensor). 409
 * `RECORD_NOT_COMPLETED` for one that is still open or was cancelled. Audited by
 * the usecase.
 *
 * Key: `pm_checklists.view`; the usecase asks the module gate and the key again.
 */
import { NextResponse, type NextRequest } from 'next/server';

import { exportChecklistRecordPdf } from '@/app-layer/usecases/pm/checklist-record-pdf';
import { withApiErrorHandling } from '@/lib/errors/api';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { exporterLocale } from '@/lib/pdf/wording';
import { requirePermission } from '@/lib/security/permission-middleware';

// PDFKit needs Node's streams and the fonts on disk.
export const runtime = 'nodejs';

export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string; recordId: string }>('pm_checklists.view', async (req: NextRequest, { params }, ctx) => {
        const { filename, body } = await exportChecklistRecordPdf(ctx, params.recordId, exporterLocale(req));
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
