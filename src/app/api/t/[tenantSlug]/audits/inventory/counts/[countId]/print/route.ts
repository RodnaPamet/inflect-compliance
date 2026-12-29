import { NextRequest, NextResponse } from 'next/server';
import { printInventoryCount } from '@/app-layer/usecases/audit-inventory-count-print';
import { InventoryPrintQuerySchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { exporterLocale, reportWording } from '@/lib/pdf/wording';

type Params = { tenantSlug: string; countId: string };

/** The count sheet as a PDF, to be filled in and signed in the store. Blind (Infleqt Audit 7b). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('audits.fieldwork', async (req: NextRequest, { params }, ctx) => {
        const { countId } = await params;
        const query = InventoryPrintQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        const { pdf, fileName } = await printInventoryCount(ctx, countId, query, await reportWording(exporterLocale(req)));
        return new NextResponse(new Uint8Array(pdf), { status: 200, headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': contentDispositionHeader(fileName), 'Cache-Control': 'no-store' } });
    }),
);
