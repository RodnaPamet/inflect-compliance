/**
 * How a search query becomes SQL parameters in the PM module (Islestone
 * module A11a; Islestone's `tests/unit/search/search-query.test.ts`,
 * sub-phase 2.7b, same licensor).
 */
import { containsPattern, escapeLike, normaliseSearchQuery, prefixPattern } from '@/lib/pm/search/query';
import { MAX_QUERY_LENGTH } from '@/lib/pm/search/types';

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
