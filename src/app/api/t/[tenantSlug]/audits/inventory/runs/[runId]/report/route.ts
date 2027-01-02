import { NextRequest, NextResponse } from 'next/server';
import { printMarginRun } from '@/app-layer/usecases/audit-inventory-margin-print';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { exporterLocale, reportWording } from '@/lib/pdf/wording';

type Params = { tenantSlug: string; runId: string };

/** A margin's profitability report as a PDF, in the reader's language (Infleqt Audit 8e). Only a margin has one. */
export const GET = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { runId } = await params;
        const { pdf, fileName } = await printMarginRun(ctx, runId, await reportWording(exporterLocale(req)));
        return new NextResponse(new Uint8Array(pdf), {
            status: 200,
            headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': contentDispositionHeader(fileName), 'Cache-Control': 'no-store' },
        });
    }),
);
