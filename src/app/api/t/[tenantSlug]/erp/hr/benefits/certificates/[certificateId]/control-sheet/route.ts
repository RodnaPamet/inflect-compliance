import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { csvForLocale } from '@/lib/csv/format-csv';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { exporterLocale } from '@/lib/pdf/wording';
import { exportNoiControlSheet } from '@/app-layer/usecases/erp/hr/benefits/certificates';

type Params = { tenantSlug: string; certificateId: string };

/** An approved certificate item by item, for its signer to type into НОИ's form; every download goes on record (P24.2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, { params }, ctx) => {
        const { certificateId } = await params;
        const locale = exporterLocale(req);
        const { csv, filename } = await exportNoiControlSheet(ctx, certificateId, locale);
        return new NextResponse(csvForLocale(csv, locale), {
            headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': contentDispositionHeader(filename), 'Cache-Control': 'private, no-store' },
        });
    }),
);
