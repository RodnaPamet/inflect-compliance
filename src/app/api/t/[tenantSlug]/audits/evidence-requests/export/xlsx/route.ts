/**
 * GET /api/t/[tenantSlug]/audits/evidence-requests/export/xlsx — the request
 * list as the caller sees it, as an Excel file (Infleqt Audit 4Un, #6457;
 * owner decisions 156-159). Under `audits.view`, the list's own gate. The
 * query is the list's state (`listExportQuery`): each filter value as its own
 * parameter, `q`, `view`, `accepted`; the server narrows its own read with the
 * list's functions. Worded in the exporter's language.
 */
import { NextRequest, NextResponse } from 'next/server';
import { exportEvidenceRequestsWorkbook } from '@/app-layer/usecases/evidence-request-export';
import { ListExportQueryError, REQUEST_FILTER_KEYS, parseListExportQuery } from '@/lib/audit-evidence-requests/list-filter';
import { badRequest } from '@/lib/errors/types';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { exporterLocale } from '@/lib/pdf/wording';
import { XLSX_CONTENT_TYPE } from '@/lib/xlsx/write-xlsx';

export const GET = withApiErrorHandling(
    requirePermission('audits.view', async (req: NextRequest, _routeArgs, ctx) => {
        let query;
        try {
            query = parseListExportQuery(REQUEST_FILTER_KEYS, req.nextUrl.searchParams);
        } catch (err) {
            if (err instanceof ListExportQueryError) throw badRequest(err.message, { reason: 'EXPORT_QUERY_INVALID' });
            throw err;
        }
        const { filename, bytes } = await exportEvidenceRequestsWorkbook(ctx, query, exporterLocale(req));
        return new NextResponse(Buffer.from(bytes), {
            status: 200,
            headers: {
                'Content-Type': XLSX_CONTENT_TYPE,
                'Content-Disposition': contentDispositionHeader(filename),
                'Cache-Control': 'no-store',
            },
        });
    }),
);
