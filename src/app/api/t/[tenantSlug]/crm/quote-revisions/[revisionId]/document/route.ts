import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { requirePermission } from '@/lib/security/permission-middleware';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { getCrmQuoteDocument } from '@/app-layer/usecases/crm/quote-documents';
import { CrmQuoteDocumentQuery } from '@/app-layer/schemas/crm/quote.schemas';

export const runtime = 'nodejs';

/**
 * A quote revision as a PDF (P06.3a), `?locale=bg|en`. An approved revision
 * answers its stored offer (rendered and stored on first read, then served
 * from storage after its SHA-256 checks); a revision never approved answers
 * a watermarked draft, not stored. `inline`, so the browser shows the
 * printable preview; the bytes are a PDF built by the server, never a file a
 * caller supplied. Read under `crm.view` and the deal's visibility.
 */
export const GET = withApiErrorHandling(
    requirePermission<{ tenantSlug: string, revisionId: string }>('crm.view', async (req: NextRequest, { params }, ctx) => {
        const query = CrmQuoteDocumentQuery.parse(Object.fromEntries(req.nextUrl.searchParams.entries()));
        const file = await getCrmQuoteDocument(ctx, params.revisionId, query.locale);
        return new NextResponse(new Uint8Array(file.bytes), {
            status: 200,
            headers: {
                'Content-Type': 'application/pdf',
                'Content-Disposition': contentDispositionHeader(file.fileName, 'inline'),
                'Content-Length': String(file.bytes.length),
                'Cache-Control': 'private, no-store',
                'X-Content-Type-Options': 'nosniff',
                'X-Quote-Document': file.draft ? 'draft' : 'offer',
                'X-Quote-Content-Hash': file.contentHash,
                'X-Quote-Document-Sha256': file.sha256,
            },
        });
    }),
);
