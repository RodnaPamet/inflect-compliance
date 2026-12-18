/**
 * "After X" or "before Y" among an ordered list (PM module A2a): the key lands
 * between the named row and its neighbour, an unknown row is a 400, and no
 * position appends.
 */
import { placeAmong } from '@/app-layer/usecases/pm/placement';

const rows = [
    { id: 'a', sortKey: 'a' },
    { id: 'b', sortKey: 'b' },
    { id: 'c', sortKey: 'c' },
];

describe('placeAmong', () => {
    it('places after a row, before its next neighbour', () => {
        const key = placeAmong(rows, { afterId: 'a' }, 'unknown');
        expect(key > 'a' && key < 'b').toBe(true);
    });

    it('places before a row, after its previous neighbour, and before the first', () => {
        const key = placeAmong(rows, { beforeId: 'c' }, 'unknown');
        expect(key > 'b' && key < 'c').toBe(true);
        expect(placeAmong(rows, { beforeId: 'a' }, 'unknown') < 'a').toBe(true);
    });

    it('appends after the last row when no position is named, and after the named last row', () => {
        expect(placeAmong(rows, {}, 'unknown') > 'c').toBe(true);
        expect(placeAmong(rows, { afterId: 'c' }, 'unknown') > 'c').toBe(true);
        expect(typeof placeAmong([], {}, 'unknown')).toBe('string');
    });

    it('refuses a row the list does not hold, with the caller\'s sentence', () => {
        expect(() => placeAmong(rows, { afterId: 'z' }, 'No such row.')).toThrow('No such row.');
    });
});
