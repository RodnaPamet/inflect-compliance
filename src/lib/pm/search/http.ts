/**
 * The limit of the routes that search by meaning (Islestone module 6.5c). They
 * ask it themselves, once the caller is known and allowed: `withApiErrorHandling`
 * counts writes alone, and passes over a limit a GET hands it.
 */
import type { NextRequest } from 'next/server';

import { PM_RELATED_SEARCH_LIMIT } from '@/lib/security/rate-limit';
import { enforceRateLimit, isRateLimitBypassed } from '@/lib/security/rate-limit-middleware';

/** The 429 of a person who searched by meaning too often this minute, on the search page and the items together. */
export function relatedSearchLimited(req: NextRequest, { userId }: { userId: string }): Response | null {
    if (isRateLimitBypassed()) return null;
    return enforceRateLimit(req, { scope: 'pm-search-related', config: PM_RELATED_SEARCH_LIMIT, userId }).response ?? null;
}
