/**
 * How a search query becomes SQL parameters in the PM module, the per-type
 * limit's bounds and the route's query (Islestone module A11; Islestone's `tests/unit/search/search-query.test.ts`,
 * sub-phase 2.7b, same licensor).
 */
import { PmSearchQuerySchema } from '@/app-layer/schemas/pm/search.schemas';
import { clampPerTypeLimit } from '@/app-layer/usecases/pm/search';
import { containsPattern, escapeLike } from '@/lib/db/like-text';
import { normaliseSearchQuery, prefixPattern } from '@/lib/pm/search/query';
import { DEFAULT_PER_TYPE_LIMIT, MAX_PER_TYPE_LIMIT, MAX_QUERY_LENGTH } from '@/lib/pm/search/types';

describe('LIKE patterns', () => {
    it('escapes the wildcards and the escape character, so they match themselves', () => {
        expect(escapeLike('50%_off\\now')).toBe('50\\%\\_off\\\\now');
        expect(containsPattern('a%b')).toBe('%a\\%b%');
        expect(prefixPattern('a_b')).toBe('a\\_b%');
    });

    it('leaves ordinary text, Cyrillic included, alone', () => {
        expect(containsPattern('вход login')).toBe('%вход login%');
    });
});

describe('normaliseSearchQuery', () => {
    it('trims and caps at MAX_QUERY_LENGTH', () => {
        expect(normaliseSearchQuery('  login  ')).toBe('login');
        expect(normaliseSearchQuery(null)).toBe('');
        expect(normaliseSearchQuery('x'.repeat(MAX_QUERY_LENGTH + 50))).toHaveLength(MAX_QUERY_LENGTH);
    });
});

describe('clampPerTypeLimit — the bounded page size', () => {
    it('defaults, floors and caps', () => {
        expect(clampPerTypeLimit(undefined)).toBe(DEFAULT_PER_TYPE_LIMIT);
        expect(clampPerTypeLimit(0)).toBe(DEFAULT_PER_TYPE_LIMIT);
        expect(clampPerTypeLimit(Number.NaN)).toBe(DEFAULT_PER_TYPE_LIMIT);
        expect(clampPerTypeLimit(7.9)).toBe(7);
        expect(clampPerTypeLimit(10_000)).toBe(MAX_PER_TYPE_LIMIT);
    });
});

describe('PmSearchQuerySchema', () => {
    it('takes q and a limit within the bound', () => {
        expect(PmSearchQuerySchema.parse({ q: 'login', limit: '10' })).toEqual({ q: 'login', limit: 10 });
        expect(PmSearchQuerySchema.parse({})).toEqual({});
    });

    it('refuses a limit past MAX_PER_TYPE_LIMIT, below 1 or not an integer, and an absurd q', () => {
        expect(() => PmSearchQuerySchema.parse({ limit: String(MAX_PER_TYPE_LIMIT + 1) })).toThrow();
        expect(() => PmSearchQuerySchema.parse({ limit: '0' })).toThrow();
        expect(() => PmSearchQuerySchema.parse({ limit: '2.5' })).toThrow();
        expect(() => PmSearchQuerySchema.parse({ q: 'x'.repeat(1001) })).toThrow();
    });
});
