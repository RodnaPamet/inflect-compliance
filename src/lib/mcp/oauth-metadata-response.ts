/**
 * The response the OAuth discovery documents are served in (#6120): public,
 * read-only, with no tenant and no row behind them. Charged against the read
 * budget per address, as the Web Bot Auth key directory is, and open to any
 * origin, because a browser-based MCP client fetches them cross-origin.
 */
import { NextResponse, type NextRequest } from 'next/server';

import { publicBaseUrl } from '@/lib/http/public-base-url';
import { enforceRateLimit } from '@/lib/security/rate-limit-middleware';
import { API_READ_LIMIT } from '@/lib/security/rate-limit';

export function oauthMetadataResponse(
    req: NextRequest,
    scope: string,
    document: (origin: string) => Record<string, unknown>,
): NextResponse {
    const limited = enforceRateLimit(req, { scope, config: API_READ_LIMIT });
    if (limited.response) return limited.response;
    return NextResponse.json(document(publicBaseUrl(req)), {
        status: 200,
        headers: {
            'Cache-Control': 'public, max-age=3600',
            'Access-Control-Allow-Origin': '*',
        },
    });
}
