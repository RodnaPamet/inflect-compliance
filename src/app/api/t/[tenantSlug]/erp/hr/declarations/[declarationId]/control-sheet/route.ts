import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { csvForLocale } from '@/lib/csv/format-csv';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { exporterLocale } from '@/lib/pdf/wording';
import { DeclarationSheetQuery } from '@/app-layer/schemas/erp/declarations.schemas';
import { exportDeclarationSheet } from '@/app-layer/usecases/erp/hr/declarations/views';

type Params = { tenantSlug: string; declarationId: string };

/** What a person enters in НАП's form, as CSV; every download goes on record (P24). */
export const GET = withApiErrorHandling(
    requirePermission<Params>('erp_hr.view', async (req: NextRequest, { params }, ctx) => {
        const { declarationId } = await params;
        const locale = exporterLocale(req);
        const { form } = DeclarationSheetQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
        const { csv, filename } = await exportDeclarationSheet(ctx, declarationId, form, locale);
        return new NextResponse(csvForLocale(csv, locale), {
            headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': contentDispositionHeader(filename), 'Cache-Control': 'private, no-store' },
        });
    }),
);
