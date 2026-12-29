import { NextRequest, NextResponse } from 'next/server';
import { exportInventoryCount } from '@/app-layer/usecases/audit-inventory-count-export';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { exporterLocale } from '@/lib/pdf/wording';
import { XLSX_CONTENT_TYPE } from '@/lib/xlsx/write-xlsx';

type Params = { tenantSlug: string; countId: string };

/** A test count as an Excel file, for the audit file: how it was drawn, its lines, numbers and decisions (Infleqt Audit 7b-2). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { countId } = await params;
        const { bytes, fileName } = await exportInventoryCount(ctx, countId, exporterLocale(req));
        return new NextResponse(Buffer.from(bytes), { status: 200, headers: { 'Content-Type': XLSX_CONTENT_TYPE, 'Content-Disposition': contentDispositionHeader(fileName), 'Cache-Control': 'no-store' } });
    }),
);
