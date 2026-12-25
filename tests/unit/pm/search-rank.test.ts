/**
 * Pure tests for the PM module's search ranking (Islestone module A11a;
 * Islestone's `tests/unit/search/search-rank.test.ts`, sub-phases 2.7b and
 * 4.1f, same licensor): work items (code: the key), projects (code: the key
 * prefix) and pages. The bands keep their order, exact over prefix over title
 * substring over subtitle substring, or the palette shows weak matches first.
 */

import { capPerType, computeContentScore, computeRankScore, isKeyOfHit, sortHits, withNameHits } from '@/lib/pm/search/rank';
import type { SearchHit, SearchResponse } from '@/lib/pm/search/types';

describe('computeRankScore — match bands', () => {
    it('exact title match outranks prefix match', () => {
        const exact = computeRankScore('login', { type: 'workItem', title: 'login' });
        const prefix = computeRankScore('log', { type: 'workItem', title: 'login' });
        expect(exact).toBeGreaterThan(prefix);
    });

    it('an exact key outranks a substring title match, whatever the case', () => {
        const key = computeRankScore('web-12', { type: 'workItem', title: 'Fix the redirect', code: 'WEB-12' });
        const substr = computeRankScore('redirect', { type: 'workItem', title: 'Fix the redirect' });
        expect(key).toBeGreaterThan(substr);
        expect(key).toBeGreaterThanOrEqual(100);
    });

    it('an exact key prefix ranks a project as an exact match', () => {
        expect(computeRankScore('web', { type: 'project', title: 'Website', code: 'WEB' })).toBe(100);
    });

    it('prefix match outranks substring title match', () => {
        const prefix = computeRankScore('fix', { type: 'workItem', title: 'Fix the redirect' });
        const substr = computeRankScore('redir', { type: 'workItem', title: 'Fix the redirect' });
        expect(prefix).toBeGreaterThan(substr);
    });

    it('title substring outranks subtitle-only substring', () => {
        const titleHit = computeRankScore('access', { type: 'project', title: 'Unauthorised access' });
        const subtitleHit = computeRankScore('access', { type: 'project', title: 'Phishing', subtitle: 'Access team' });
        expect(titleHit).toBeGreaterThan(subtitleHit);
    });

    it('an empty code never makes every query a prefix match', () => {
        expect(computeRankScore('zzz', { type: 'project', title: 'anything', code: '' })).toBe(0);
    });

    it('case-insensitive matching', () => {
        expect(computeRankScore('LOGIN', { type: 'workItem', title: 'login page' })).toBe(
            computeRankScore('login', { type: 'workItem', title: 'login page' }),
        );
    });

    it('returns 0 for empty query', () => {
        expect(computeRankScore('', { type: 'workItem', title: 'anything' })).toBe(0);
        expect(computeRankScore('   ', { type: 'workItem', title: 'anything' })).toBe(0);
    });

    it('a word match no band names (words in another order) scores the baseline only', () => {
        // The full-text index finds "redirect login" in "Login redirect"; it
        // ranks below every substring hit.
        const words = computeRankScore('redirect login', { type: 'workItem', title: 'Login redirect' });
        expect(words).toBe(1);
        expect(words).toBeLessThan(computeRankScore('redirect', { type: 'project', title: 'Login redirect' }));
    });

    it('type baseline cannot promote a weak match over a strong one', () => {
        const weakItem = computeRankScore('direc', { type: 'workItem', title: 'Redirect' });
        const strongProject = computeRankScore('billing', { type: 'project', title: 'billing' });
        expect(strongProject).toBeGreaterThan(weakItem);
    });
});

function hit(id: string, type: SearchHit['type'], score: number): SearchHit {
    return {
        id,
        type,
        title: id,
        subtitle: null,
        href: `/x/${id}`,
        score,
        matchedIn: 'title',
        snippet: null,
    };
}

describe('sortHits', () => {
    it('orders by score DESC', () => {
        expect(sortHits([hit('a', 'workItem', 10), hit('b', 'workItem', 50), hit('c', 'workItem', 30)]).map((h) => h.id)).toEqual(['b', 'c', 'a']);
    });

    it('breaks ties by type baseline (work item > project)', () => {
        expect(sortHits([hit('p1', 'project', 30), hit('w1', 'workItem', 30)]).map((h) => h.id)).toEqual(['w1', 'p1']);
    });

    it('breaks remaining ties by id, by code unit (deterministic)', () => {
        expect(sortHits([hit('z', 'workItem', 30), hit('a', 'workItem', 30), hit('B', 'workItem', 30)]).map((h) => h.id)).toEqual(['B', 'a', 'z']);
    });
});

describe('capPerType', () => {
    it('keeps everything when under the cap', () => {
        const out = capPerType([hit('w1', 'workItem', 50), hit('p1', 'project', 40)], 5);
        expect(out.kept).toHaveLength(2);
        expect(out.truncated).toBe(false);
        expect(out.perTypeCounts).toEqual({ workItem: 1, project: 1 });
    });

    it('caps each type independently and flags truncated', () => {
        const out = capPerType([hit('w1', 'workItem', 50), hit('w2', 'workItem', 49), hit('w3', 'workItem', 48), hit('p1', 'project', 40)], 2);
        expect(out.kept.map((h) => h.id)).toEqual(['w1', 'w2', 'p1']);
        expect(out.perTypeCounts).toEqual({ workItem: 2, project: 1 });
        expect(out.truncated).toBe(true);
    });

    it('zero-fills perTypeCounts', () => {
        expect(capPerType([], 5)).toEqual({ kept: [], perTypeCounts: { workItem: 0, project: 0 }, truncated: false });
    });

    it('respects the input order — caller must pre-sort by score', () => {
        expect(capPerType([hit('low', 'workItem', 10), hit('high', 'workItem', 90)], 1).kept.map((h) => h.id)).toEqual(['low']);
    });
});

describe('pages', () => {
    it('a page title ranks in the title bands, between a work item and a project on a tie', () => {
        const page = computeRankScore('runbook', { type: 'page', title: 'Runbook' });
        expect(page).toBeGreaterThan(computeRankScore('runbook', { type: 'page', title: 'The runbook' }));
        expect(sortHits([hit('p1', 'project', 30), hit('g1', 'page', 30), hit('w1', 'workItem', 30)]).map((h) => h.id)).toEqual(['w1', 'g1', 'p1']);
    });

    it("a page's body or comment ranks below every page title match, ordered by its full-text rank", () => {
        const weakestTitle = computeRankScore('zz', { type: 'page', title: 'aa bb' });
        expect(computeContentScore(1, 'page')).toBeLessThan(weakestTitle);
        expect(computeContentScore(0.9, 'page')).toBeGreaterThan(computeContentScore(0.1, 'page'));
        expect(computeContentScore(Number.NaN, 'page')).toBe(computeContentScore(0, 'page'));
    });

    it('capPerType counts the kinds the route names, zero-filled', () => {
        expect(capPerType([], 5, ['page'])).toEqual({ kept: [], perTypeCounts: { page: 0 }, truncated: false });
        const out = capPerType([hit('g1', 'page', 9), hit('g2', 'page', 8)], 1, ['page']);
        expect(out).toMatchObject({ perTypeCounts: { page: 1 }, truncated: true });
        expect(out.kept.map((h) => h.id)).toEqual(['g1']);
    });
});

describe("withNameHits: what an attached file's name found", () => {
    const answer = (hits: SearchHit[], over: Partial<SearchResponse['meta']> = {}): SearchResponse => ({
        hits,
        meta: { query: 'q', perTypeCounts: { workItem: hits.length }, perTypeLimit: 2, truncated: false, contentMatchesBounded: false, ...over },
    });

    it('comes after the rest, each record once, within the limit of its kind', () => {
        const merged = withNameHits(answer([hit('a', 'workItem', 50)]), answer([hit('a', 'workItem', 9), hit('b', 'workItem', 8), hit('c', 'workItem', 7)]));
        expect(merged.hits.map((h) => h.id)).toEqual(['a', 'b']);
        expect(merged.meta).toMatchObject({ perTypeCounts: { workItem: 2 }, truncated: true });
    });

    it('a record found twice is not a cut answer, and a bounded search stays said', () => {
        const merged = withNameHits(answer([hit('a', 'workItem', 50)]), answer([hit('a', 'workItem', 9)], { contentMatchesBounded: true }));
        expect(merged.meta).toMatchObject({ truncated: false, contentMatchesBounded: true });
    });

    it('without an answer for the names, what was found stays as it is', () => {
        const found = answer([hit('a', 'workItem', 50)]);
        expect(withNameHits(found, null)).toBe(found);
    });
});

it('a query is a key when it is one hit’s whole key, not a part of it or a title (6.5c)', () => {
    const hit = (over: Partial<SearchHit>): SearchHit => ({ type: 'workItem', id: 'w', title: 'Fix', subtitle: 'WEB-1', href: '/', score: 100, matchedIn: 'key', snippet: null, ...over });
    expect(isKeyOfHit([hit({ matchedIn: 'title' }), hit({})])).toBe(true);
    expect(isKeyOfHit([hit({ score: 60 }), hit({ matchedIn: 'title' })])).toBe(false);
    expect(isKeyOfHit([])).toBe(false);
});
