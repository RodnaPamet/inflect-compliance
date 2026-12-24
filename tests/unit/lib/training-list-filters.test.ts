/**
 * The Training list's filters as the URL carries them: the search trimmed and
 * cut to its maximum, statuses read from a comma list or repeated values,
 * unknown ones dropped and the rest put in a fixed order, so equal filters give
 * one key and one `GET /training` query.
 */
import {
    TRAINING_SEARCH_MAX_LENGTH,
    normaliseTrainingFilters,
    trainingFiltersKey,
    trainingFiltersQuery,
} from '@/lib/training-list';

describe('normaliseTrainingFilters', () => {
    it('reads nothing as no search and no status', () => {
        expect(normaliseTrainingFilters({})).toEqual({ q: '', statuses: [] });
        expect(normaliseTrainingFilters({ q: null, status: null })).toEqual({ q: '', statuses: [] });
    });

    it('trims the search and cuts it to the maximum length rather than refusing it', () => {
        const long = `  ${'x'.repeat(TRAINING_SEARCH_MAX_LENGTH + 50)}  `;
        expect(normaliseTrainingFilters({ q: long }).q).toBe('x'.repeat(TRAINING_SEARCH_MAX_LENGTH));
        expect(normaliseTrainingFilters({ q: '  phishing  ' }).q).toBe('phishing');
    });

    it('reads a comma-separated status, drops unknown values and keeps the fixed order', () => {
        expect(normaliseTrainingFilters({ status: 'OVERDUE, ASSIGNED,bogus' }).statuses).toEqual([
            'ASSIGNED',
            'OVERDUE',
        ]);
    });

    it('reads a repeated status and de-duplicates it', () => {
        expect(
            normaliseTrainingFilters({ status: ['COMPLETED', 'IN_PROGRESS,COMPLETED', 'completed'] }).statuses,
        ).toEqual(['IN_PROGRESS', 'COMPLETED']);
    });
});

describe('trainingFiltersKey', () => {
    it('gives the same key for the same filters however the URL spelled them', () => {
        const a = normaliseTrainingFilters({ q: ' a ', status: 'OVERDUE,ASSIGNED' });
        const b = normaliseTrainingFilters({ q: 'a', status: ['ASSIGNED', 'OVERDUE'] });
        expect(trainingFiltersKey(a)).toBe(trainingFiltersKey(b));
        expect(trainingFiltersKey(a)).toBe('["a",["ASSIGNED","OVERDUE"]]');
    });
});

describe('trainingFiltersQuery', () => {
    it('is empty for no filters', () => {
        expect(trainingFiltersQuery({ q: '', statuses: [] }).toString()).toBe('');
    });

    it('carries the search and the statuses as one comma list', () => {
        const p = trainingFiltersQuery({ q: 'gdpr basics', statuses: ['ASSIGNED', 'OVERDUE'] });
        expect(p.get('q')).toBe('gdpr basics');
        expect(p.get('status')).toBe('ASSIGNED,OVERDUE');
    });
});
