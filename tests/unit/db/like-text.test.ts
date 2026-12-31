/** A text for LIKE, with its own signs taken as they are (`src/lib/db/like-text.ts`). */
import { containsPattern, escapeLike } from '@/lib/db/like-text';

describe('a text sent to LIKE', () => {
    it('keeps the three pattern signs as themselves', () => {
        expect(escapeLike('50%_a\\b')).toBe('50\\%\\_a\\\\b');
        expect(containsPattern('50%_a\\b')).toBe('%50\\%\\_a\\\\b%');
    });

    it('leaves every other text alone', () => {
        for (const text of ['', 'склад 12', 'ISO 27001 (A.5)', "O'Brien-Ltd.", 'cm5x1abc']) expect(escapeLike(text)).toBe(text);
    });
});
