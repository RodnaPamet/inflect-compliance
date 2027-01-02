import { NextRequest, NextResponse } from 'next/server';
import { exportInventoryRun } from '@/app-layer/usecases/audit-inventory-run-export';
import { exportAgeingRun } from '@/app-layer/usecases/audit-inventory-ageing-export';
import { exportComparisonRun } from '@/app-layer/usecases/audit-inventory-comparison-export';
import { exportMarginRun } from '@/app-layer/usecases/audit-inventory-margin-export';
import { procedureOfRun } from '@/app-layer/usecases/audit-inventory-runs';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { exporterLocale } from '@/lib/pdf/wording';
import { XLSX_CONTENT_TYPE } from '@/lib/xlsx/write-xlsx';

type Params = { tenantSlug: string; runId: string };

/** A calculation as an Excel file, for the audit file: what it was made with, what it found, its listed items and decisions (Infleqt Audit 7c, 7d, 7e, 8e). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { runId } = await params;
        const procedure = await procedureOfRun(ctx, runId);
        const exporter = procedure === 'AGEING' ? exportAgeingRun : procedure === 'COUNT_COMPARISON' ? exportComparisonRun : procedure === 'MARGIN' ? exportMarginRun : exportInventoryRun;
        const { bytes, fileName } = await exporter(ctx, runId, exporterLocale(req));
        return new NextResponse(Buffer.from(bytes), { status: 200, headers: { 'Content-Type': XLSX_CONTENT_TYPE, 'Content-Disposition': contentDispositionHeader(fileName), 'Cache-Control': 'no-store' } });
    }),
);
