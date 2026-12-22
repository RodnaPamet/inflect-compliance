/**
 * `mergeSpans` — which type an overlapping pair keeps. The higher score wins;
 * on an equal score the earlier type in `PII_ENTITY_TYPES` wins, whatever order
 * the detector returned the spans in; a lower-scoring overlap never takes over.
 */
import { mergeSpans } from '@/lib/ai/pii/redact';
import type { PiiEntityType } from '@/lib/ai/pii/scope';

const TEXT = 'Contact Petar at petar@example.com today';

describe('mergeSpans type selection for overlapping spans', () => {
    it('keeps the earlier entity type on an equal score, whichever comes second', () => {
        const merged = mergeSpans(TEXT, [
            { type: 'EMAIL_ADDRESS', start: 8, end: 20, score: 0.7 },
            { type: 'PERSON', start: 10, end: 34, score: 0.7 },
        ]);
        expect(merged).toEqual([{ type: 'PERSON', start: 8, end: 34 }]);
    });

    it('does not switch to a later entity type on an equal score', () => {
        const merged = mergeSpans(TEXT, [
            { type: 'PERSON', start: 8, end: 20, score: 0.5 },
            { type: 'BG_EGN', start: 12, end: 30, score: 0.5 },
        ]);
        expect(merged).toEqual([{ type: 'PERSON', start: 8, end: 30 }]);
    });

    it('keeps the current type when the overlapping span scores lower', () => {
        const merged = mergeSpans(TEXT, [
            { type: 'PHONE_NUMBER', start: 8, end: 20, score: 0.9 },
            { type: 'PERSON', start: 10, end: 34, score: 0.2 },
        ]);
        expect(merged).toEqual([{ type: 'PHONE_NUMBER', start: 8, end: 34 }]);
    });

    it('ranks a type outside the ordered list as the first, on an equal score', () => {
        const unknownType = 'LOCATION' as unknown as PiiEntityType;
        const merged = mergeSpans(TEXT, [
            { type: 'EMAIL_ADDRESS', start: 8, end: 20, score: 0.6 },
            { type: unknownType, start: 10, end: 34, score: 0.6 },
        ]);
        expect(merged).toEqual([{ type: unknownType, start: 8, end: 34 }]);

        const reverse = mergeSpans(TEXT, [
            { type: unknownType, start: 8, end: 20, score: 0.6 },
            { type: 'EMAIL_ADDRESS', start: 10, end: 34, score: 0.6 },
        ]);
        expect(reverse).toEqual([{ type: unknownType, start: 8, end: 34 }]);
    });
});
