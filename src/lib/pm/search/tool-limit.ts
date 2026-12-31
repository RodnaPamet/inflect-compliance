/**
 * Whether a person's tools searched by meaning too often this minute (Islestone
 * module 6.5d): the assistant they ask, the agent runs they started and the keys
 * they made, counted together in one process.
 *
 * The number is the routes' (`./http.ts`). It is counted beside theirs and not
 * with them, because their key holds the caller's address and a tool call has
 * none. A model is told in the tool's answer, so this is no 429.
 */
import { checkRateLimit, PM_RELATED_SEARCH_LIMIT } from '@/lib/security/rate-limit';
import { isRateLimitBypassed } from '@/lib/security/rate-limit-key';

export function relatedToolSearchLimited({ userId }: { userId: string }): boolean {
    return !isRateLimitBypassed() && !checkRateLimit(`pm-search-related-tool:user:${userId}`, PM_RELATED_SEARCH_LIMIT).allowed;
}
