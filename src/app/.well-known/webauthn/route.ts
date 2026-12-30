/**
 * GET /.well-known/webauthn: which other addresses may use a passkey made on
 * this one (WebAuthn Level 3, "Related Origins").
 *
 * This deployment answers on several addresses and moves from one to another
 * (docs/runbooks/app-domain-move.md). A browser ties a passkey to the host it
 * was made on; it lets a page on another host ask for it only when this
 * document, read from the passkey's own host, lists that page's origin. So it
 * is asked for by the browser itself, with no cookie, and the old host must go
 * on answering it, never redirecting it, for as long as anybody holds a passkey
 * made there.
 *
 * It names this deployment's own addresses, which are public, and nothing of
 * any tenant. 404 when it has none a browser would run WebAuthn on.
 */
import { NextResponse, type NextRequest } from 'next/server';

import { passkeyOrigins } from '@/lib/auth/passkey-host';
import { API_READ_LIMIT } from '@/lib/security/rate-limit';
import { enforceRateLimit } from '@/lib/security/rate-limit-middleware';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(req: NextRequest): NextResponse {
    const limited = enforceRateLimit(req, { scope: 'webauthn-related-origins', config: API_READ_LIMIT });
    if (limited.response) return limited.response;

    const origins = passkeyOrigins();
    if (origins.length === 0) {
        return new NextResponse(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
    }
    return NextResponse.json({ origins });
}
