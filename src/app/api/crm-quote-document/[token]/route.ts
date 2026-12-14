import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { CRM_QUOTE_DOCUMENT_READ_LIMIT } from '@/lib/security/rate-limit';
import { enforceRateLimit, getClientIp, isRateLimitBypassed } from '@/lib/security/rate-limit-middleware';
import { openCrmQuoteDocumentLink } from '@/app-layer/usecases/crm/quote-document-public';

export const runtime = 'nodejs';

// PUBLIC unauthenticated (Inflect Business P06.3a): a customer opens the
// stored quote offer a seller's link names. The token is the only thing that
// names the workspace; the usecase finds the link by the token's SHA-256,
// asks that it is live, that the workspace holds CRM now and that the link's
// creator may still read the revision, and serves the stored bytes after
// their hash checks. Every refusal reads 404.
//
// `withApiErrorHandling` throttles only mutations, so the read is throttled
// here, per IP.
function applyReadRateLimit(req: NextRequest): NextResponse | null {
    if (isRateLimitBypassed()) return null;
    const enforcement = enforceRateLimit(req, {
        scope: 'crm-quote-document-read',
        config: CRM_QUOTE_DOCUMENT_READ_LIMIT,
        ip: getClientIp(req),
    });
    return enforcement.response ?? null;
}

export const GET = withApiErrorHandling(
    async (req: NextRequest, { params }: { params: Promise<{ token: string }> }) => {
        const { token } = await params;
        const limited = applyReadRateLimit(req);
        if (limited) return limited;
        const file = await openCrmQuoteDocumentLink(token);
        return new NextResponse(new Uint8Array(file.bytes), {
            status: 200,
            headers: {
                'Content-Type': 'application/pdf',
                'Content-Disposition': contentDispositionHeader(file.fileName, 'inline'),
                'Content-Length': String(file.bytes.length),
                'Cache-Control': 'private, no-store',
                'X-Content-Type-Options': 'nosniff',
                'X-Robots-Tag': 'noindex, nofollow',
                'Referrer-Policy': 'no-referrer',
            },
        });
    },
);
