import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { exporterLocale } from '@/lib/pdf/wording';
import { downloadCrmInvoiceHandoff } from '@/app-layer/usecases/crm/invoice-handoffs';

/**
 * The handoff as CSV for the person issuing the invoices (P07.1): one row per
 * quote line, each instruction's own columns repeated. Cells are neutralised
 * against spreadsheet formulas. 409 `CRM_INVOICE_HANDOFF_ALTERED` when an
 * accepted revision no longer checks out.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, batchId: string }>('crm.finance_review', async (req: NextRequest, { params }, ctx) => {
        const { filename, csv } = await downloadCrmInvoiceHandoff(ctx, params.batchId, { locale: exporterLocale(req) });
        return new NextResponse(csv, {
            status: 200,
            headers: {
                'Content-Type': 'text/csv; charset=utf-8',
                'Content-Disposition': contentDispositionHeader(filename),
            },
        });
    }),
);
