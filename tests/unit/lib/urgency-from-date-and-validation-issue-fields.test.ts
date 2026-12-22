/**
 * `urgencyFromDate` classifies a concrete date against a `now` anchor with
 * the same thresholds as the whole-day scale, and `validationIssueFields` /
 * `validationIssueMessages` read only well-formed VALIDATION_ERROR details,
 * skipping malformed issues rather than throwing.
 */
import { urgencyFromDate, URGENCY_MS } from '@/lib/urgency';
import { validationIssueFields, validationIssueMessages } from '@/lib/api-error';

const NOW = new Date('2026-06-01T12:00:00.000Z');
const at = (offsetMs: number): Date => new Date(NOW.getTime() + offsetMs);

describe('urgencyFromDate', () => {
    it('reads a date one millisecond in the past as overdue', () => {
        expect(urgencyFromDate(at(-1), NOW)).toBe('overdue');
    });

    it('reads now itself and the urgent boundary as urgent', () => {
        expect(urgencyFromDate(at(0), NOW)).toBe('urgent');
        expect(urgencyFromDate(at(URGENCY_MS.URGENT), NOW)).toBe('urgent');
    });

    it('reads just past the urgent window up to the upcoming boundary as upcoming', () => {
        expect(urgencyFromDate(at(URGENCY_MS.URGENT + 1), NOW)).toBe('upcoming');
        expect(urgencyFromDate(at(URGENCY_MS.UPCOMING), NOW)).toBe('upcoming');
    });

    it('reads anything beyond the upcoming window as normal', () => {
        expect(urgencyFromDate(at(URGENCY_MS.UPCOMING + 1), NOW)).toBe('normal');
    });
});

describe('validationIssueFields', () => {
    it('is empty for a body that is not an object', () => {
        expect(validationIssueFields(null)).toEqual([]);
        expect(validationIssueFields('refused')).toEqual([]);
    });

    it('is empty when the body carries no error object', () => {
        expect(validationIssueFields({})).toEqual([]);
        expect(validationIssueFields({ error: 'VALIDATION_ERROR' })).toEqual([]);
    });

    it('names each top-level field once, in order, skipping issues with no usable path', () => {
        const body = {
            error: {
                code: 'VALIDATION_ERROR',
                details: [
                    null,
                    'not an issue',
                    { path: 'name' },
                    { path: [] },
                    { path: ['title', 'en'] },
                    { path: ['owner'] },
                    { path: ['title'] },
                    { path: [0, 'label'] },
                ],
            },
        };
        expect(validationIssueFields(body)).toEqual(['title', 'owner', '0']);
    });
});

describe('validationIssueMessages', () => {
    it('is empty for a body that is not an object or carries no error object', () => {
        expect(validationIssueMessages(undefined)).toEqual([]);
        expect(validationIssueMessages({ error: null })).toEqual([]);
    });

    it('skips an issue that is not an object and keeps the readable messages once each', () => {
        const body = {
            error: {
                code: 'VALIDATION_ERROR',
                details: [null, 7, { message: 'Title is required' }, { message: 'Title is required' }],
            },
        };
        expect(validationIssueMessages(body)).toEqual(['Title is required']);
    });
});
