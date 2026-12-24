/**
 * The PM module's page tree rules (`src/app-layer/domain/pm/page-tree.ts`,
 * Islestone module A24; Islestone's owner decisions 341 and 344), pure:
 * pages nest at most ten levels, a move under the page's own subtree is a
 * cycle, and a delete group's root is the page whose parent is not in it.
 */
import { MAX_PAGE_DEPTH, pageGroupRoots, pageMoveRefusal, subpageFits } from '@/app-layer/domain/pm/page-tree';

/** A parent chain of `n` levels, the parent itself first. */
const chain = (n: number) => Array.from({ length: n }, (_, i) => `up${i}`);

describe('the page tree rules', () => {
    it('a page may go to the top level, or under a parent its subtree still fits under', () => {
        expect(MAX_PAGE_DEPTH).toBe(10);
        expect(pageMoveRefusal('p', [], ['p'], [0])).toBeNull();
        expect(pageMoveRefusal('p', chain(9), ['p'], [0])).toBeNull();
        expect(pageMoveRefusal('p', chain(8), ['p', 'kid'], [0, 1])).toBeNull();
    });

    it('refuses a move past ten levels, counting the whole subtree, and names the depth it would make', () => {
        expect(pageMoveRefusal('p', chain(10), ['p'], [0])).toEqual({ reason: 'PAGE_TOO_DEEP', depth: 11 });
        expect(pageMoveRefusal('p', chain(9), ['p', 'kid', 'grandkid'], [0, 1, 2])).toEqual({ reason: 'PAGE_TOO_DEEP', depth: 12 });
        // The top level has its limit too.
        expect(pageMoveRefusal('p', [], ['p', 'deep'], [0, 10])).toEqual({ reason: 'PAGE_TOO_DEEP', depth: 11 });
    });

    it('refuses a move under the page itself or a page below it, before it looks at the depth', () => {
        expect(pageMoveRefusal('p', ['p'], ['p'], [0])).toEqual({ reason: 'PAGE_WOULD_CYCLE' });
        expect(pageMoveRefusal('p', ['kid', 'p', 'top'], ['p', 'kid'], [0, 1])).toEqual({ reason: 'PAGE_WOULD_CYCLE' });
        expect(pageMoveRefusal('p', ['kid'], ['p', 'kid'], [0, 1])).toEqual({ reason: 'PAGE_WOULD_CYCLE' });
    });

    it('a new subpage fits under every level but the tenth', () => {
        expect([0, 1, 9].map(subpageFits)).toEqual([true, true, true]);
        expect([10, 11].map(subpageFits)).toEqual([false, false]);
    });

    it("a delete group's roots are the pages whose parent is not in the group, in id order", () => {
        expect(pageGroupRoots([{ id: 'b', parentId: 'a' }, { id: 'a', parentId: 'outside' }, { id: 'c', parentId: 'b' }])).toEqual(['a']);
        expect(pageGroupRoots([{ id: 'z', parentId: null }, { id: 'y', parentId: 'elsewhere' }])).toEqual(['y', 'z']);
        expect(pageGroupRoots([])).toEqual([]);
    });
});
