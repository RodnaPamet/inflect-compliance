import { NextRequest, NextResponse } from 'next/server';
import { withApiErrorHandling } from '@/lib/errors/api';
import { contentDispositionHeader } from '@/lib/http/content-disposition';
import { DSAR_EXPORT_LINK_LIMIT } from '@/lib/security/rate-limit';
import { enforceRateLimit, getClientIp, isRateLimitBypassed } from '@/lib/security/rate-limit-middleware';
import { openPersonExportLink } from '@/app-layer/usecases/person-export/person-exports';

export const runtime = 'nodejs';

// PUBLIC unauthenticated (F4 step 7): the person an access request is about
// opens the export a second person released to them. The token is the only
// thing that names the export; the usecase finds it by the token's SHA-256,
// asks that it is released and its link live, delivers it once and deletes
// the file. Every refusal reads 404.
//
// `withApiErrorHandling` throttles only mutations, so the read is throttled
// here, per IP.
function applyReadRateLimit(req: NextRequest): NextResponse | null {
    if (isRateLimitBypassed()) return null;
    const enforcement = enforceRateLimit(req, {
        scope: 'dsar-export-link',
        config: DSAR_EXPORT_LINK_LIMIT,
        ip: getClientIp(req),
    });
    return enforcement.response ?? null;
}

export const GET = withApiErrorHandling(
    async (req: NextRequest, { params }: { params: Promise<{ token: string }> }) => {
        const { token } = await params;
        const limited = applyReadRateLimit(req);
        if (limited) return limited;
        const file = await openPersonExportLink(token);
        return new NextResponse(new Uint8Array(file.bytes), {
            status: 200,
            headers: {
                'Content-Type': 'application/zip',
                'Content-Disposition': contentDispositionHeader(file.fileName, 'attachment'),
                'Content-Length': String(file.bytes.length),
                'Cache-Control': 'private, no-store',
                'X-Content-Type-Options': 'nosniff',
                'X-Robots-Tag': 'noindex, nofollow',
                'Referrer-Policy': 'no-referrer',
            },
        });
    },
);
