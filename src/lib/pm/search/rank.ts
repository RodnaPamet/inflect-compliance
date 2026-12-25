/**
 * Pure ranking helpers for the PM module's search (Islestone module A11b;
 * Islestone's `src/lib/search/rank.ts`, sub-phase 2.7b, same licensor, which
 * took the bands, the sort and the cap-after-sort from this repository's
 * `src/lib/search/rank.ts`).
 *
 * Pulled out of the usecase so the scoring rules are unit-
 * testable without touching Prisma. The function here is the
 * ONLY place that decides hit ordering — the API contract
 * promises score-DESC ordering, so a future change to the rule
 * lands in one place and propagates everywhere.
 *
 * Scoring rule (higher is better):
 *
 *   exact match on normalised title/code      → 100
 *   prefix match on normalised title/code     →  60
 *   substring match in normalised title       →  30
 *   substring match in normalised subtitle    →  10
 *   plus per-type baseline so ties break by
 *   "a member is more likely to want a work
 *    item than a project"                     → +0..1
 *
 * A work item's code is its key (`WEB-12`) and a project's its key prefix
 * (`WEB`), so a typed key is an exact match and ranks first. A word match
 * the full-text index found but no band names (the words in another order)
 * scores the baseline only, below every substring hit.
 *
 * A description or comment match, or a page body or page comment match,
 * scores `computeContentScore`, which stays below every title
 * match of its kind.
 *
 * Numbers are arbitrary but spaced so the bands are visually
 * obvious in test snapshots (a substring hit can't accidentally
 * outrank an exact hit even if the type baseline is high).
 */

import type { SearchHit, SearchHitType, SearchResponse } from './types';

// ─── Per-type baseline ────────────────────────────────────────────────

/**
 * Tiebreak hint when two hits across different kinds match the
 * query equally well. Magnitudes are tiny relative to the
 * match-quality bands so ranking is dominated by relevance, not
 * type bias.
 */
const TYPE_BASELINE: Record<SearchHitType, number> = {
    workItem: 1,
    page: 0.5,
    project: 0,
};

// ─── Normalise ────────────────────────────────────────────────────────

function normalise(s: string | null | undefined): string {
    return (s ?? '').trim().toLowerCase();
}

// ─── Rank ─────────────────────────────────────────────────────────────

/** From this score on, the query is the hit's title or key itself. */
export const EXACT_MATCH_SCORE = 100;

/** Did the query name a record by its key? Then it says nothing for a search by meaning to be near to (6.5c). */
export const isKeyOfHit = (hits: readonly SearchHit[]): boolean => hits.some((h) => h.matchedIn === 'key' && h.score >= EXACT_MATCH_SCORE);

export interface RankInput {
    type: SearchHitType;
    title: string;
    subtitle?: string | null;
    /** Optional code (a work item's key, a project's key prefix) — exact-match candidate. */
    code?: string | null;
}

export function computeRankScore(query: string, input: RankInput): number {
    const q = normalise(query);
    if (!q) return 0;
    const title = normalise(input.title);
    const subtitle = normalise(input.subtitle);
    const code = normalise(input.code);

    let score = 0;
    // Exact match on either the code or the title — strongest signal.
    if (code === q || title === q) {
        score += EXACT_MATCH_SCORE;
    } else if ((code !== '' && code.startsWith(q)) || title.startsWith(q)) {
        // Prefix — strong signal for "I started typing what I want".
        score += 60;
    } else if (title.includes(q)) {
        score += 30;
    } else if (subtitle.includes(q)) {
        score += 10;
    }
    return score + TYPE_BASELINE[input.type];
}

/**
 * A work item found only in its description or a comment , or a page only in
 * its body or a comment: below every title band and below a
 * title word match of its kind (the baseline), above nothing a band names,
 * ordered among themselves by the full-text rank (`ts_rank`, clamped to 0..1).
 */
export function computeContentScore(rank: number, type: 'workItem' | 'page' = 'workItem'): number {
    const r = Number.isFinite(rank) ? Math.min(Math.max(rank, 0), 1) : 0;
    return TYPE_BASELINE[type] - 0.5 + r * 0.4;
}

// ─── Sort + cap ────────────────────────────────────────────────────────

/**
 * Sort hits by score DESC with deterministic id tiebreaker. The
 * id tiebreak makes two equally-scored hits land in a stable
 * order across requests — useful for snapshot tests, useful for
 * people who can predict where the second-best match will sit.
 * Ids compare by code unit (`<`), never `localeCompare`, so the
 * order does not depend on the server's locale.
 */
export function sortHits(hits: ReadonlyArray<SearchHit>): SearchHit[] {
    return [...hits].sort((a, b) => {
        if (a.score !== b.score) return b.score - a.score;
        if (a.type !== b.type) return TYPE_BASELINE[b.type] - TYPE_BASELINE[a.type];
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
}

/**
 * Apply per-type cap AFTER ranking, so the highest-scoring hits
 * within each type survive even when the underlying DB returned
 * more rows than the cap allows. The counts name the kinds the route
 * searches, zero-filled (`/search`: work items and projects, the default).
 */
export function capPerType(
    hits: ReadonlyArray<SearchHit>,
    limit: number,
    kinds: readonly SearchHitType[] = ['workItem', 'project'],
): { kept: SearchHit[]; perTypeCounts: Partial<Record<SearchHitType, number>>; truncated: boolean } {
    const counts: Partial<Record<SearchHitType, number>> = Object.fromEntries(kinds.map((k) => [k, 0]));
    const kept: SearchHit[] = [];
    let truncated = false;
    // Iterate in score-DESC order (caller pre-sorts).
    for (const hit of hits) {
        const count = counts[hit.type] ?? 0;
        if (count < limit) {
            counts[hit.type] = count + 1;
            kept.push(hit);
        } else {
            truncated = true;
        }
    }
    return { kept, perTypeCounts: counts, truncated };
}

/**
 * One answer with the hits found by an attached file's name after it (A32g): an
 * item or a page found already keeps its own hit, and each kind stays within its
 * cap.
 */
export function withNameHits(found: SearchResponse, byName: SearchResponse | null): SearchResponse {
    if (!byName) return found;
    const known = new Set(found.hits.map((h) => `${h.type}:${h.id}`));
    const limit = found.meta.perTypeLimit;
    const counts = { ...found.meta.perTypeCounts };
    const fresh = byName.hits.filter((h) => !known.has(`${h.type}:${h.id}`));
    const added = fresh.filter((h) => {
        const n = counts[h.type] ?? 0;
        if (n < limit) counts[h.type] = n + 1;
        return n < limit;
    });
    return {
        hits: [...found.hits, ...added],
        meta: {
            ...found.meta,
            perTypeCounts: counts,
            truncated: found.meta.truncated || byName.meta.truncated || added.length < fresh.length,
            contentMatchesBounded: found.meta.contentMatchesBounded || byName.meta.contentMatchesBounded,
        },
    };
}
