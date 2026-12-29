/**
 * One keyboard step of a dashboard widget (`placement.ts`, #6905) follows
 * react-grid-layout's rules: the columns, one cell as the smallest size, no
 * overlap, no gap above a widget, and up or down pass a neighbour instead of
 * stopping where compaction would undo the step.
 */
import type { Layout, LayoutItem } from 'react-grid-layout/core';

import { MOVE_STEPS, SIZE_STEPS, sameCells, stepLayout, type PlacementStep } from '@/components/ui/dashboard-widgets/placement';

const COLS = 12;
/** Frozen, so a step that wrote into the layout it was given would throw. */
const grid = (...cells: Array<[string, number, number, number, number]>): Layout =>
    Object.freeze(cells.map(([i, x, y, w, h]) => Object.freeze({ i, x, y, w, h, static: false })));
const cells = (layout: Layout | null) => layout && Object.fromEntries(layout.map((l) => [l.i, [l.x, l.y, l.w, l.h]]));

/** Two widgets side by side over a wide one. */
const PAGE = grid(['a', 0, 0, 6, 2], ['b', 6, 0, 6, 3], ['c', 0, 3, 12, 4]);

describe('stepLayout', () => {
    it('moves a widget one column, and the neighbour it meets makes room', () => {
        expect(cells(stepLayout(grid(['a', 0, 0, 3, 2], ['b', 6, 0, 3, 2]), 'a', 'right', COLS))).toEqual({ a: [1, 0, 3, 2], b: [6, 0, 3, 2] });
        expect(cells(stepLayout(PAGE, 'a', 'right', COLS))).toEqual({ a: [1, 0, 6, 2], b: [6, 2, 6, 3], c: [0, 5, 12, 4] });
    });

    it('moves down past the widget below it and back up, in one step each', () => {
        const stack = grid(['a', 0, 0, 12, 2], ['b', 0, 2, 12, 5], ['c', 0, 7, 12, 1]);
        const down = stepLayout(stack, 'a', 'down', COLS)!;
        expect(cells(down)).toEqual({ b: [0, 0, 12, 5], a: [0, 5, 12, 2], c: [0, 7, 12, 1] });
        expect(cells(stepLayout(down, 'a', 'up', COLS))).toEqual(cells(stack));
    });

    it('changes the width and the height by one cell, and what is below makes room', () => {
        expect(cells(stepLayout(PAGE, 'b', 'taller', COLS))).toEqual({ a: [0, 0, 6, 2], b: [6, 0, 6, 4], c: [0, 4, 12, 4] });
        expect(cells(stepLayout(PAGE, 'a', 'narrower', COLS))).toEqual({ a: [0, 0, 5, 2], b: [6, 0, 6, 3], c: [0, 3, 12, 4] });
        expect(cells(stepLayout(PAGE, 'b', 'shorter', COLS))).toEqual({ a: [0, 0, 6, 2], b: [6, 0, 6, 2], c: [0, 2, 12, 4] });
    });

    it('leads nowhere that a host would refuse: 24 rows are the tallest, and the 48th the last a widget begins in', () => {
        expect(cells(stepLayout(grid(['a', 0, 0, 6, 23]), 'a', 'taller', COLS))).toEqual({ a: [0, 0, 6, 24] });
        expect(stepLayout(grid(['a', 0, 0, 6, 24]), 'a', 'taller', COLS)).toBeNull();
        const full = (last: number) => grid(['a', 0, 0, 12, 23], ['b', 0, 23, 12, last - 23], ['c', 0, last, 6, 2], ['d', 6, last, 6, 2]);
        expect(cells(stepLayout(full(46), 'a', 'taller', COLS))).toMatchObject({ c: [0, 47, 6, 2] });
        expect(stepLayout(full(47), 'a', 'taller', COLS)).toBeNull();
        // Wider, "c" would push "d" below itself.
        expect(stepLayout(full(47), 'c', 'wider', COLS)).toBeNull();
    });

    it.each<[PlacementStep, Layout]>([
        ['left', PAGE],
        ['right', grid(['a', 9, 0, 3, 2])],
        ['up', PAGE],
        ['down', grid(['a', 0, 0, 3, 2])],
        ['narrower', grid(['a', 0, 0, 1, 1])],
        ['wider', grid(['a', 9, 0, 3, 2])],
        ['shorter', grid(['a', 0, 0, 1, 1])],
    ])('answers null where the widget cannot go further: %s', (step, layout) => {
        expect(stepLayout(layout, 'a', step, COLS)).toBeNull();
    });

    it('keeps the least and the most size a widget sets', () => {
        const sized: Layout = [{ i: 'a', x: 0, y: 0, w: 3, h: 2, minW: 3, maxH: 2 }];
        expect(stepLayout(sized, 'a', 'narrower', COLS)).toBeNull();
        expect(stepLayout(sized, 'a', 'taller', COLS)).toBeNull();
    });

    it('answers null for a widget that is not there', () => {
        expect(stepLayout(PAGE, 'gone', 'left', COLS)).toBeNull();
    });

    it('keeps every widget on the grid, whole and apart from the others, whatever the steps', () => {
        // A fixed walk (no random source): every widget takes every step in turn.
        const steps = [...MOVE_STEPS, ...SIZE_STEPS];
        let layout: Layout = PAGE;
        for (let n = 0; n < 240; n += 1) {
            const id = ['a', 'b', 'c'][n % 3]!;
            layout = stepLayout(layout, id, steps[(n * 5 + Math.floor(n / 7)) % steps.length]!, COLS) ?? layout;
            const overlaps = (p: LayoutItem, q: LayoutItem) => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h;
            expect(layout.filter((l) => l.x < 0 || l.y < 0 || l.w < 1 || l.h < 1 || l.x + l.w > COLS)).toEqual([]);
            expect(layout.flatMap((p, i) => layout.slice(i + 1).filter((q) => overlaps(p, q)))).toEqual([]);
        }
        expect(sameCells(layout, PAGE)).toBe(false);
    });
});

describe('sameCells', () => {
    it('compares places and sizes by widget, whatever their order', () => {
        expect(sameCells(PAGE, [...PAGE].reverse())).toBe(true);
        expect(sameCells(PAGE, PAGE.slice(1))).toBe(false);
        expect(sameCells(PAGE, grid(['a', 0, 0, 6, 2], ['b', 6, 0, 5, 3], ['c', 0, 3, 12, 4]))).toBe(false);
    });
});
