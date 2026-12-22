/**
 * The PM module's search contract (Islestone module A11b; Islestone's
 * `src/lib/search/types.ts`, sub-phases 2.7b and 2.7f, same licensor).
 *
 * One typed payload for the quick-open palette and the search page. The API
 * ranks, truncates and names what matched, so every client renders the same
 * hits in the same order; the module's words for a kind and a match are the
 * catalogue's, so nothing here is copy. A hit says nothing of what the reader
 * may do with it: that is the item's own page.
 */

/** Every kind a hit may be. */
export type SearchHitType = 'workItem' | 'project' | 'page';

/**
 * Where a hit matched: its title (or a project's name), its key (or a
 * project's key prefix), a work item's description, a page's body,
 * one of its comments (an item's or a page's), or the name of a file attached to
 * it or to a comment (A32g). Content matches rank below every title match.
 */
export type SearchMatchSource = 'title' | 'key' | 'description' | 'body' | 'comment' | 'attachment';

// ─── Hit shape ─────────────────────────────────────────────────────────

/**
 * One row in the unified search response.
 *
 * `score` is the API's relevance ordering signal — higher is
 * better. The API also returns hits in score-DESC order, so a
 * dumb client can ignore the field entirely; it's exposed so
 * future surfaces can re-sort or threshold.
 *
 * Stable key is `${type}:${id}` — useful for React `key=` props
 * across mixed-type lists.
 */
export interface SearchHit {
    type: SearchHitType;
    /** Entity primary key (cuid). */
    id: string;
    /** Main label rendered on the row. */
    title: string;
    /** Its key, or a project's key prefix; `null` for a page. */
    subtitle: string | null;
    /** Tenant-scoped detail page href the row should navigate to on select. */
    href: string;
    /** Bounded relevance score. Implementation-specific magnitude; only ordering is part of the contract. */
    score: number;
    /** Where it matched. */
    matchedIn: SearchMatchSource;
    /**
     * For a description, body, comment or file name match: a short window of the matched text
     * (at most `SNIPPET_LENGTH` characters plus ellipses), read under the
     * caller's visibility and never stored; `null` otherwise.
     */
    snippet: string | null;
}

// ─── Top-level payload ─────────────────────────────────────────────────

export interface SearchResponseMeta {
    /** Echo of the trimmed query the API actually used. */
    query: string;
    /**
     * Per-type result count after capping, for each kind the route searches
     * (`/search`: work items and projects; `/search/pages`: pages).
     */
    perTypeCounts: Partial<Record<SearchHitType, number>>;
    /** True when ANY type hit its per-type cap (so client can show "+more"). */
    truncated: boolean;
    /** Per-type cap actually applied. */
    perTypeLimit: number;
    /**
     * More descriptions and comments (or, on `/search/pages`, page bodies and
     * page comments) matched than the content search ranks (owner decision
     * 250): the content hits are the best of the most recently written
     * matches, and the palette says so. Titles, keys and project names are
     * always searched in full.
     */
    contentMatchesBounded: boolean;
}

export interface SearchResponse {
    hits: SearchHit[];
    meta: SearchResponseMeta;
}

// ─── Tunables ──────────────────────────────────────────────────────────

/**
 * Per-type cap. Five hits per kind keeps the palette readable and each read
 * small; the search page asks for `MAX_PER_TYPE_LIMIT`.
 */
export const DEFAULT_PER_TYPE_LIMIT = 5;

/**
 * The most hits per type one call may ask for (`limit`): the bounded page
 * size. Above it a member should use the list pages, whose `q` filter pages.
 */
export const MAX_PER_TYPE_LIMIT = 25;

/**
 * Minimum query length the API accepts. Below this, we return an
 * empty result set without hitting the DB. Mirrors the
 * client-side gate so behaviour is consistent.
 *
 * Set to 1 so single-character queries (`1`, `2`, etc.) can match
 * keys and numeric identifiers — a member searching for an item's
 * number should be able to find it.
 */
export const MIN_QUERY_LENGTH = 1;

/**
 * Maximum query length we'll accept. Defends against pathological
 * input that would still pass the trim guard (a 10MB string of
 * "a" characters). Anything longer is truncated.
 */
export const MAX_QUERY_LENGTH = 200;

/** The longest snippet a description, body or comment hit carries. */
export const SNIPPET_LENGTH = 120;

/**
 * How many of the best content hits of a response carry a snippet: each
 * snippet is a decrypted read, so the rest carry `null`.
 */
export const SNIPPET_HITS = 5;
