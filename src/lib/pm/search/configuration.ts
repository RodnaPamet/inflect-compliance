/**
 * What the PM module's search vectors are built from (Islestone module A11a;
 * Islestone's `src/lib/search/configuration.ts`, sub-phase 2.7f, same
 * licensor). The configuration's name and its fixtures are the module's
 * contract (`src/lib/modules/pm/contract/search-configuration.ts`), which
 * Platform's startup and readiness checks read.
 *
 * Pure: no database access here, so the guards and unit tests can read it.
 */
export { SEARCH_CONFIGURATION, SEARCH_CONFIGURATION_FIXTURES } from '@/lib/modules/pm/contract/search-configuration';

/**
 * The build revision of every stored vector (`SearchVector.revision`). Bump it
 * when the configuration, its dictionary or `searchableText` changes: the
 * nightly `pm-search-index-rebuild` job rewrites every row below it.
 */
export const SEARCH_VECTOR_REVISION = 1;

/**
 * The most characters of one text that are vectorised, so a vector stays far
 * below PostgreSQL's one-megabyte `tsvector` limit.
 */
export const MAX_VECTORISED_LENGTH = 100_000;

/** A mention token (`<@userId>`, `src/lib/pm/mention-token.ts`): names a person, never searchable text. */
const MENTION_TOKEN = /<@[^<>\s]{1,80}>/g;

/**
 * The text a vector is built from: the item text's plain-text projection
 * without mention tokens (a user id is not a word anybody searches for, and a
 * person's id must not become a lexeme), capped at
 * {@link MAX_VECTORISED_LENGTH}. `''` when nothing is left, which the
 * repository treats as "no vector".
 */
export function searchableText(text: string | null | undefined): string {
    if (!text) return '';
    return text.slice(0, MAX_VECTORISED_LENGTH).replace(MENTION_TOKEN, ' ').trim();
}
