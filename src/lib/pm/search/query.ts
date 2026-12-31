/**
 * How a search query becomes SQL parameters in the PM module (Islestone
 * module A11; Islestone's `src/lib/search/query.ts`, sub-phase 2.7b, same
 * licensor).
 *
 * Pure and client-safe. The query is always a bind parameter; `@/lib/search/like`
 * makes a typed `%`, `_` or `\` match itself rather than act as a wildcard.
 */
import { MAX_QUERY_LENGTH } from './types';

/** The most rows one repository search read returns, whatever the caller asks. */
export const SEARCH_ROW_CAP = 100;

/** Trim and cap a raw query; `''` when nothing is left. */
export function normaliseSearchQuery(raw: string | null | undefined): string {
    return (raw ?? '').trim().slice(0, MAX_QUERY_LENGTH).trim();
}
