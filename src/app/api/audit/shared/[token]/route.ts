import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getPackByShareToken, addShareComment } from '@/app-layer/usecases/audit-readiness';
import { withApiErrorHandling } from '@/lib/errors/api';
import { jsonResponse } from '@/lib/api-response';
import { API_READ_LIMIT, API_MUTATION_LIMIT } from '@/lib/security/rate-limit';
import { enforceRateLimit, getClientIp, isRateLimitBypassed } from '@/lib/security/rate-limit-middleware';
import { z } from 'zod';

// A rate-limit scope is logged when a request is refused and is returned in the
// 429 body, so it names the share by a digest and never by the token itself.
// One digest per token keeps one budget per share.
function shareScope(kind: 'read' | 'write', token: string): string {
    const digest = createHash('sha256').update(`rate-limit-scope:${token}`).digest('hex');
    return `audit-share-${kind}:${digest.slice(0, 16)}`;
}

// PUBLIC unauthenticated GET — the token IS the auth, and it does an
// unbounded pack+items read per request. `withApiErrorHandling` only
// rate-limits mutation methods, so this read is unthrottled by default.
// Throttle it explicitly, keyed on (IP, token): the token in the scope
// namespace isolates each share while the IP bounds a single scraper.
function applyShareReadRateLimit(req: NextRequest, token: string): NextResponse | null {
    if (isRateLimitBypassed()) return null;
    const enforcement = enforceRateLimit(req, {
        scope: shareScope('read', token),
        config: API_READ_LIMIT,
        ip: getClientIp(req),
    });
    return enforcement.response ?? null;
}

export const GET = withApiErrorHandling(async (req: NextRequest, { params: paramsPromise }: { params: Promise<{ token: string }> }) => {
    const params = await paramsPromise;
    const limitResponse = applyShareReadRateLimit(req, params.token);
    if (limitResponse) return limitResponse;

    const data = await getPackByShareToken(params.token);
    return jsonResponse(data);
});

// Return channel — the token-bearing external auditor sends a message
// back to the tenant (comment / request more evidence / raise a
// finding/question). PUBLIC endpoint: the token IS the auth. The usecase
// re-validates the token (not revoked, not expired) before any write.
//
// RATE LIMIT — per token, matching the GET above.
//
// `withApiErrorHandling` does apply the default mutation limit, but that limit
// is keyed `(IP, userId)` and **userId is null for every caller here**, because
// nobody is authenticated. So the whole unauthenticated internet shared one
// bucket per IP across every share link, and one compromised token could be
// used to flood a single tenant's return channel from a rotating source.
//
// Scoping it per token is the same reasoning the GET already carried, applied
// to the side that WRITES: the token namespace isolates each share so one
// abused link cannot spend another's budget, and the IP still bounds a single
// flooder within a share.
function applyShareWriteRateLimit(req: NextRequest, token: string): NextResponse | null {
    if (isRateLimitBypassed()) return null;
    const enforcement = enforceRateLimit(req, {
        scope: shareScope('write', token),
        config: API_MUTATION_LIMIT,
        ip: getClientIp(req),
    });
    return enforcement.response ?? null;
}

const ShareCommentSchema = z.object({
    kind: z.enum(['COMMENT', 'EVIDENCE_REQUEST', 'FINDING', 'QUESTION']),
    body: z.string().min(1).max(10000),
    authorLabel: z.string().max(200).optional(),
    auditPackItemId: z.string().min(1).optional(),
}).strip();

export const POST = withApiErrorHandling(async (req: NextRequest, { params: paramsPromise }: { params: Promise<{ token: string }> }) => {
    const params = await paramsPromise;
    const limitResponse = applyShareWriteRateLimit(req, params.token);
    if (limitResponse) return limitResponse;

    const input = ShareCommentSchema.parse(await req.json());
    const created = await addShareComment(params.token, input);
    return jsonResponse(created, { status: 201 });
});
