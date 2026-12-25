/**
 * The PM module's search parameters (Islestone module A11b; Islestone's
 * `src/lib/schemas/search.ts`, sub-phase 2.7b, same licensor).
 *
 * `q` is trimmed and cut to `MAX_QUERY_LENGTH` by the usecase; a parameter far
 * past that is refused rather than read. `limit` is the hits per type, bounded
 * by `MAX_PER_TYPE_LIMIT`: a larger page is a 400, not a silent cap.
 */
import { z } from 'zod';

import { MAX_PER_TYPE_LIMIT } from '@/lib/pm/search/types';

export const PmSearchQuerySchema = z.object({
    q: z.string().max(1000).optional(),
    limit: z.coerce.number().int().min(1).max(MAX_PER_TYPE_LIMIT).optional(),
});

/** `/pm/search/related` (6.5c). `only=meaning` leaves out the word search, for a page that made it already. */
export const PmRelatedQuerySchema = z.object({
    q: z.string().max(1000).optional(),
    only: z.literal('meaning').optional(),
});
