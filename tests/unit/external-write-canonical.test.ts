/**
 * The comparison form a write's drift check reads: an unchanged record must
 * compare equal whatever order its keys arrive in, and a changed one must not.
 */
import { canonical } from '@/app-layer/usecases/external-write-canonical';

describe('canonical', () => {
    it('sorts keys at every depth, so key order never reads as a change', () => {
        expect(canonical({ b: 1, a: { d: 2, c: 3 } })).toBe(canonical({ a: { c: 3, d: 2 }, b: 1 }));
        expect(canonical({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
    });

    it('keeps array order, because an array that moved is a different record', () => {
        expect(canonical([1, 2])).not.toBe(canonical([2, 1]));
        expect(canonical([{ y: 1, x: 2 }])).toBe('[{"x":2,"y":1}]');
    });

    it('never reads two different dates as equal', () => {
        // A walker that treated a Date as a plain object would write `{}` for both.
        expect(canonical({ at: new Date('2026-01-01T00:00:00Z') })).not.toBe(
            canonical({ at: new Date('2026-01-02T00:00:00Z') }),
        );
    });

    it('passes scalars and null through unchanged', () => {
        expect(canonical(null)).toBe('null');
        expect(canonical('x')).toBe('"x"');
        expect(canonical({ v: null })).toBe('{"v":null}');
    });
});
