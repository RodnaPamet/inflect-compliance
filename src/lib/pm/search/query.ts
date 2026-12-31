/**
 * How a search query becomes SQL parameters in the PM module (Islestone
 * module A11; Islestone's `src/lib/search/query.ts`, sub-phase 2.7b, same
 * licensor).
 *
 * Pure and client-safe. The query is always a bind parameter; these helpers
 * only shape it. A typed `%`, `_` or `\` matches itself (`@/lib/db/like-text`).
 */
import { escapeLike } from '@/lib/db/like-text';
import { MAX_QUERY_LENGTH } from './types';

/** The most rows one repository search read returns, whatever the caller asks. */
export const SEARCH_ROW_CAP = 100;

/** `text%`, escaped: a prefix match. */
export function prefixPattern(text: string): string {
    return `${escapeLike(text)}%`;
}

/** Trim and cap a raw query; `''` when nothing is left. */
export function normaliseSearchQuery(raw: string | null | undefined): string {
    return (raw ?? '').trim().slice(0, MAX_QUERY_LENGTH).trim();
}
