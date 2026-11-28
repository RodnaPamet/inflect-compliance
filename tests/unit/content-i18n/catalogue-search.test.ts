/**
 * A search typed in the reader's language finds catalogue rows still holding
 * the English a workspace installed (#5996).
 */
import {
    CATALOGUE_SEARCH_MAX_SOURCES,
    catalogueSourcesMatching,
    catalogueTranslationsMatching,
    translateContentText,
    translatedSearchConditions,
} from '@/lib/content-i18n/dictionary';

describe('catalogueTranslationsMatching', () => {
    it('finds the English source of a translation containing the query, ignoring case', () => {
        expect(translateContentText('bg', 'Access to source code')).toBe('Достъп до изходен код');
        const matches = catalogueTranslationsMatching('ИЗХОДЕН КОД');
        expect(matches.get('Access to source code')).toBe('Достъп до изходен код');
    });

    it('asks nothing for an ASCII query, which the stored English already answers', () => {
        expect(catalogueSourcesMatching('source code')).toEqual([]);
    });

    it('asks nothing for a single character', () => {
        expect(catalogueSourcesMatching('д')).toEqual([]);
    });

    it('caps the sources, shortest translations first', () => {
        const sources = catalogueSourcesMatching('на');
        expect(sources).toHaveLength(CATALOGUE_SEARCH_MAX_SOURCES);
        const lengths = sources.map((s) => (translateContentText('bg', s) ?? '').length);
        expect(lengths).toEqual([...lengths].sort((a, b) => a - b));
    });

    it('finds nothing for text no translation contains', () => {
        expect(catalogueSourcesMatching('жщюяжщюя')).toEqual([]);
    });
});

describe('translatedSearchConditions', () => {
    it('builds one IN condition per field', () => {
        const conditions = translatedSearchConditions('изходен код', ['name', 'objective']);
        expect(conditions).toHaveLength(2);
        expect(conditions[0].name.in).toContain('Access to source code');
        expect(conditions[1].objective.in).toContain('Access to source code');
    });

    it('is empty when nothing matches, so a caller can spread it', () => {
        expect(translatedSearchConditions('source code', ['name'])).toEqual([]);
    });
});
