/**
 * A page's text in pieces for the assistant (Islestone module 6.4e): each fits
 * its bytes as JSON writes them, ends after a line where there is one, and the
 * pieces together are the text. What a person may read of one is held on real
 * rows in `tests/integration/pm-assistant-figures.test.ts`.
 */
import { pieceOf } from '@/app-layer/usecases/pm/assistant-pages';

const bytes = (text: string): number => Buffer.byteLength(JSON.stringify(text)) - 2;
const piecesOf = (text: string, budget: number): string[] => {
    const pieces: string[] = [];
    for (let from = 0; from < text.length; from += pieces.at(-1)!.length) pieces.push(pieceOf(text.slice(from), budget));
    return pieces;
};

describe('a piece of a text', () => {
    it('is the whole of one that fits', () => {
        expect(pieceOf('', 10)).toBe('');
        expect(pieceOf('a\nb', 10)).toBe('a\nb');
    });

    it.each([
        ['plain lines', 'one line of words\n'.repeat(50)],
        ['Bulgarian, two bytes a letter', 'ред с български думи\n'.repeat(50)],
        ['what JSON writes longer: quotes, backslashes, tabs and control characters', 'a "quoted" \\ \t \u0001 word\n'.repeat(50)],
        ['one line longer than any piece', 'x'.repeat(500)],
        ['characters of two units', '🙂'.repeat(200)],
    ])('fits, and with the others is the text: %s', (_name, text) => {
        const pieces = piecesOf(text, 101);
        expect(pieces.length).toBeGreaterThan(3);
        expect(pieces.join('')).toBe(text);
        for (const piece of pieces) {
            expect(bytes(piece)).toBeLessThanOrEqual(101);
            expect(/[\uD800-\uDBFF]$/.test(piece)).toBe(false);
        }
    });

    it('ends after a line, so none is read in halves', () => {
        for (const piece of piecesOf('one line of words\n'.repeat(50), 101)) expect(piece.endsWith('\n')).toBe(true);
    });
});
