/**
 * "Tidy up" (Islestone module A30c; Islestone's
 * `tests/unit/canvas/auto-layout.test.ts`, sub-phase 4.2d, same licensor; its
 * owner decisions 381 and 522): the layered layout of one group of shapes, its
 * centre kept; and over an editor, the scope (the selection of two or more, else
 * the canvas), one group a parent (a frame's children inside it), connectors
 * lifted to the group's shapes and never moved, a frame grown to hold its tidied
 * children and never shrunk, and every move in one batch after one history
 * stopping point (one undo).
 */
import { fitFrameToChildren, FRAME_PADDING, placeGroup, runTidyUp, tidyUpScope, type TidyEditorLike, type TidyNode } from '@/lib/pm/canvas/tidy-up';

/** Between two layers: the process canvas's own. */
const RANK_GAP = 80;
const node = (id: string, x: number, y: number, w = 100, h = 50): TidyNode => ({ id, x, y, w, h });
const centroid = (m: Map<string, { x: number; y: number }>) => {
    const ps = [...m.values()];
    return { x: ps.reduce((s, p) => s + p.x, 0) / ps.length, y: ps.reduce((s, p) => s + p.y, 0) / ps.length };
};

describe('placeGroup', () => {
    const nodes = [node('a', 500, 900), node('b', 20, 40), node('c', 300, 300)];
    const edges = [
        { source: 'a', target: 'b' },
        { source: 'b', target: 'c' },
    ];

    it('lays a chain out left to right, one layer apart, on one line', () => {
        const out = placeGroup(nodes, edges, 'LR');
        const [a, b, c] = ['a', 'b', 'c'].map((id) => out.get(id)!);
        expect(a!.x).toBeLessThan(b!.x);
        expect(b!.x).toBeLessThan(c!.x);
        expect(b!.x - a!.x).toBeCloseTo(100 + RANK_GAP);
        expect(a!.y).toBeCloseTo(b!.y);
    });

    it('lays it out top to bottom', () => {
        const out = placeGroup(nodes, edges, 'TB');
        expect(out.get('a')!.y).toBeLessThan(out.get('b')!.y);
        expect(out.get('b')!.y).toBeLessThan(out.get('c')!.y);
        expect(out.get('a')!.x).toBeCloseTo(out.get('c')!.x);
    });

    it("keeps the group's centroid where it was", () => {
        const out = placeGroup(nodes, edges, 'LR');
        const before = { x: (500 + 20 + 300) / 3, y: (900 + 40 + 300) / 3 };
        expect(centroid(out).x).toBeCloseTo(before.x);
        expect(centroid(out).y).toBeCloseTo(before.y);
    });

    it('is the same whatever order the shapes come in, and leaves fewer than two shapes alone', () => {
        const a = placeGroup(nodes, edges, 'LR');
        const b = placeGroup([...nodes].reverse(), [...edges].reverse(), 'LR');
        expect(Object.fromEntries(b)).toEqual(Object.fromEntries(a));
        expect(placeGroup([node('solo', 1, 2)], [], 'LR').size).toBe(0);
    });

    it('drops edges that leave the group or loop on one shape, and lays out shapes with no size', () => {
        const out = placeGroup([node('x', 0, 0, 0, Number.NaN), node('y', 0, 0)], [{ source: 'x', target: 'x' }, { source: 'x', target: 'gone' }], 'LR');
        expect(out.size).toBe(2);
        expect([...out.values()].filter((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))).toEqual([]);
    });
});

describe('fitFrameToChildren (decision 522)', () => {
    it('grows a frame to the right and down to hold its tidied children, with the padding', () => {
        const fit = fitFrameToChildren({ w: 300, h: 100 }, [node('a', 20, 20), node('b', 250, 120)]);
        expect(fit).toEqual({ w: 350 + FRAME_PADDING, h: 170 + FRAME_PADDING, dx: 0, dy: 0 });
    });

    it('keeps the size of a frame already large enough, and never shrinks one', () => {
        expect(fitFrameToChildren({ w: 1000, h: 800 }, [node('a', 20, 20), node('b', 250, 120)])).toEqual({ w: 1000, h: 800, dx: 0, dy: 0 });
        // Children well inside a large frame never pull its edges in.
        expect(fitFrameToChildren({ w: 1000, h: 800 }, [node('a', 900, 700, 50, 50)])).toEqual({ w: 1000, h: 800, dx: 0, dy: 0 });
    });

    it('moves a group that starts before the left or top edge in to the padding, then grows to hold it', () => {
        const fit = fitFrameToChildren({ w: 200, h: 200 }, [node('a', -60, 10), node('b', 80, -30)]);
        expect(fit.dx).toBe(FRAME_PADDING + 60);
        expect(fit.dy).toBe(FRAME_PADDING + 30);
        // b ends at 80 + 84 + 100 = 264 > 200; a ends at 10 + 54 + 50 = 114 < 200.
        expect(fit).toEqual({ w: 264 + FRAME_PADDING, h: 200, dx: 84, dy: 54 });
    });

    it('holds the children the tidy left where they are too, without moving them', () => {
        const fit = fitFrameToChildren({ w: 400, h: 300 }, [node('a', 10, 10)], [node('stay', 500, 20)]);
        expect(fit).toEqual({ w: 600 + FRAME_PADDING, h: 300, dx: 0, dy: 0 });
        expect(fitFrameToChildren({ w: 400, h: 300 }, [], [node('stay', 900, 900)])).toEqual({ w: 400, h: 300, dx: 0, dy: 0 });
    });
});

describe('runTidyUp, over an editor', () => {
    type Shape = { id: string; type: string; x: number; y: number; parentId: string; props?: { w?: number; h?: number } };
    const PAGE = 'page:p';
    function fakeEditor(shapes: Shape[], bindings: Record<string, Array<{ toId: string; terminal: string }>>, selected: string[] = []) {
        const calls: string[] = [];
        let batch: Array<{ id: string; x?: number; y?: number; props?: { w: number; h: number } }> = [];
        const editor: TidyEditorLike = {
            getCurrentPageShapes: () => shapes,
            getSelectedShapes: () => shapes.filter((s) => selected.includes(s.id)),
            getShapePageBounds: (id: never) => {
                const p = shapes.find((s) => s.id === (id as string))?.props;
                return { w: p?.w ?? 100, h: p?.h ?? 50 };
            },
            getBindingsFromShape: (shape: never) => (bindings[(shape as Shape).id] ?? []).map((b) => ({ fromId: (shape as Shape).id, toId: b.toId, props: { terminal: b.terminal } })),
            markHistoryStoppingPoint: () => calls.push('mark'),
            run: (fn: () => void) => {
                calls.push('run');
                fn();
            },
            updateShapes: (partials: never) => {
                calls.push('update');
                batch = partials as typeof batch;
            },
        };
        return { editor, calls, moved: () => batch };
    }
    const shapes: Shape[] = [
        { id: 'shape:a', type: 'note', x: 0, y: 0, parentId: PAGE },
        { id: 'shape:b', type: 'geo', x: 900, y: 700, parentId: PAGE },
        { id: 'shape:frame', type: 'frame', x: 400, y: 400, parentId: PAGE },
        { id: 'shape:in1', type: 'text', x: 10, y: 300, parentId: 'shape:frame' },
        { id: 'shape:in2', type: 'text', x: 200, y: 10, parentId: 'shape:frame' },
        { id: 'shape:arrow', type: 'arrow', x: 5, y: 5, parentId: PAGE },
    ];
    // The connector runs from a to the frame's child, so on the page it joins a to the frame.
    const bindings = { 'shape:arrow': [{ toId: 'shape:a', terminal: 'start' }, { toId: 'shape:in1', terminal: 'end' }] };

    it('tidies the whole canvas, each parent on its own, in one batch after one stopping point', () => {
        const { editor, calls, moved } = fakeEditor(shapes, bindings);
        expect(tidyUpScope(editor)).toBe('canvas');
        const n = runTidyUp(editor, 'LR');
        expect(calls).toEqual(['mark', 'run', 'update']);
        expect(n).toBe(moved().length);
        const ids = moved().map((u) => u.id);
        expect(ids).not.toContain('shape:arrow');
        const at = new Map(moved().map((u) => [u.id, u] as const));
        const pos = (id: string) => {
            const s = shapes.find((x) => x.id === id)!;
            const u = at.get(id);
            return { x: u?.x ?? s.x, y: u?.y ?? s.y };
        };
        // The lifted connector puts the frame a layer after a on the page.
        expect(pos('shape:frame').x - pos('shape:a').x).toBeGreaterThanOrEqual(RANK_GAP);
        // The frame's children are laid out in the frame's own coordinates, around their own centroid.
        const inside = ['shape:in1', 'shape:in2'].map(pos);
        expect((inside[0]!.x + inside[1]!.x) / 2).toBeCloseTo(105, 5);
        expect((inside[0]!.y + inside[1]!.y) / 2).toBeCloseTo(155, 5);
        // The frame (100 by 50 here) grew to hold them, and was laid out on the page at its new size.
        const grown = at.get('shape:frame')!.props!;
        expect(grown.w).toBeCloseTo(Math.max(inside[0]!.x, inside[1]!.x) + 100 + FRAME_PADDING, 5);
        expect(grown.h).toBeCloseTo(Math.max(inside[0]!.y, inside[1]!.y) + 50 + FRAME_PADDING, 5);
        expect(moved().filter((u) => u.id === 'shape:frame')).toHaveLength(1);
    });

    it('keeps the size of a frame already large enough for its tidied children', () => {
        const big = shapes.map((s) => (s.id === 'shape:frame' ? { ...s, props: { w: 2000, h: 2000 } } : s));
        const { editor, moved } = fakeEditor(big, bindings);
        runTidyUp(editor, 'LR');
        expect(moved().find((u) => u.id === 'shape:frame')?.props).toBeUndefined();
        expect(moved().map((u) => u.id)).toEqual(expect.arrayContaining(['shape:in1', 'shape:in2']));
    });

    it('moves children laid out past the left or top edge in, so they start at the padding', () => {
        // Around a centroid near the frame's top-left corner, the tidied pair starts above the frame's edge.
        const near = [
            { id: 'shape:f', type: 'frame', x: 0, y: 0, parentId: PAGE, props: { w: 400, h: 400 } },
            { id: 'shape:c1', type: 'geo', x: 0, y: 0, parentId: 'shape:f' },
            { id: 'shape:c2', type: 'geo', x: 0, y: 0, parentId: 'shape:f' },
        ];
        const { editor, moved } = fakeEditor(near, {});
        runTidyUp(editor, 'LR');
        const kids = moved().filter((u) => u.id !== 'shape:f');
        expect(Math.min(...kids.map((u) => u.x!))).toBeGreaterThanOrEqual(0);
        expect(Math.min(...kids.map((u) => u.y!))).toBeCloseTo(FRAME_PADDING, 5);
        expect(moved().find((u) => u.id === 'shape:f')?.props).toBeUndefined();
    });

    it('tidies the selection of two or more shapes only, and writes nothing when nothing moves', () => {
        const sel = fakeEditor(shapes, bindings, ['shape:a', 'shape:b', 'shape:arrow']);
        expect(tidyUpScope(sel.editor)).toBe('selection');
        runTidyUp(sel.editor, 'TB');
        expect(sel.moved().map((u) => u.id).sort()).toEqual(['shape:a', 'shape:b']);
        // One shape selected (connectors not counted) is the whole canvas again.
        expect(tidyUpScope(fakeEditor(shapes, bindings, ['shape:a', 'shape:arrow']).editor)).toBe('canvas');
        const lone = fakeEditor([shapes[0]!], {});
        expect(runTidyUp(lone.editor, 'LR')).toBe(0);
        expect(lone.calls).toEqual([]);
    });
});
