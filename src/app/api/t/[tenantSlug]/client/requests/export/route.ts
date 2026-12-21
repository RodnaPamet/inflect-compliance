/**
 * GET /api/t/[tenantSlug]/client/requests/export — a client user's own request
 * list as an Excel file (Infleqt Audit 4Un, #6457; owner decision 158). The
 * Client namespace's builder holds the caller to a Client of an audit-edition
 * workspace; the read is the Client scope's, narrowed by the list's own state
 * (`listExportQuery`). Never a note, a tag or anything else of the firm's.
 */
import { NextRequest, NextResponse } from 'next/server';
import { getClientCtx } from '@/app-layer/context';
import { exportClientEvidenceRequestsWorkbook } from '@/app-layer/usecases/evidence-request-export';
import {
    CLIENT_REQUEST_FILTER_KEYS,
    ListExportQueryError,
    parseListExportQuery,
} from '@/lib/audit-evidence-requests/list-filter';
import { badRequest } from '@/lib/errors/types';
import { withApiErrorHandling } from '@/lib/errors/api';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { exporterLocale } from '@/lib/pdf/wording';
import { XLSX_CONTENT_TYPE } from '@/lib/xlsx/write-xlsx';

export const GET = withApiErrorHandling(
    async (req: NextRequest, { params }: { params: Promise<{ tenantSlug: string }> }) => {
        const ctx = await getClientCtx(await params, req);
        let query;
        try {
            query = parseListExportQuery(CLIENT_REQUEST_FILTER_KEYS, req.nextUrl.searchParams);
        } catch (err) {
            if (err instanceof ListExportQueryError) throw badRequest(err.message, { reason: 'EXPORT_QUERY_INVALID' });
            throw err;
        }
        const { filename, bytes } = await exportClientEvidenceRequestsWorkbook(ctx, query, exporterLocale(req));
        return new NextResponse(Buffer.from(bytes), {
            status: 200,
            headers: {
                'Content-Type': XLSX_CONTENT_TYPE,
                'Content-Disposition': contentDispositionHeader(filename),
                'Cache-Control': 'no-store',
            },
        });
    },
);
