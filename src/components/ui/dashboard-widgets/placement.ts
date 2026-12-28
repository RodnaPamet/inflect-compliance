/**
 * One keyboard step of a widget on `<DashboardGrid>` (#6905), by
 * react-grid-layout's own rules: its bounds and smallest size, its collisions
 * and its compaction, so a widget stands where the same drag or the same pull
 * of its corner would have put it.
 */
import {
    applyPositionConstraints,
    applySizeConstraints,
    bottom,
    cloneLayout,
    defaultConstraints,
    getLayoutItem,
    moveElement,
    verticalCompactor,
    type Layout,
} from 'react-grid-layout/core';

export const MOVE_STEPS = ['left', 'right', 'up', 'down'] as const;
export const SIZE_STEPS = ['narrower', 'wider', 'shorter', 'taller'] as const;
export type PlacementStep = (typeof MOVE_STEPS)[number] | (typeof SIZE_STEPS)[number];

const DELTA: Record<PlacementStep, { x?: number; y?: number; w?: number; h?: number }> = {
    left: { x: -1 },
    right: { x: 1 },
    up: { y: -1 },
    down: { y: 1 },
    narrower: { w: -1 },
    wider: { w: 1 },
    shorter: { h: -1 },
    taller: { h: 1 },
};

/**
 * What both hosts store (their `WidgetSizeSchema` and `WidgetPositionSchema`): a
 * widget at most 24 rows high, that begins at row 47 at the latest, counted from 0.
 * A write past either is refused whole, so no step leads there.
 */
export const MAX_WIDGET_ROWS = 24;
const LAST_START_ROW = 47;
const storable = (layout: Layout): Layout | null => (layout.every((item) => item.y <= LAST_START_ROW) ? layout : null);

/** True when both layouts put the same items in the same cells. */
export function sameCells(a: Layout, b: Layout): boolean {
    return (
        a.length === b.length &&
        a.every((item) => {
            const other = getLayoutItem(b, item.i);
            return other !== undefined && other.x === item.x && other.y === item.y && other.w === item.w && other.h === item.h;
        })
    );
}

function moveTo(layout: Layout, id: string, x: number, y: number, cols: number): Layout {
    // `moveElement` writes into the items it is given.
    const copy = cloneLayout(layout);
    const item = getLayoutItem(copy, id)!;
    return verticalCompactor.compact(moveElement(copy, item, x, y, true, false, 'vertical', cols), cols);
}

/**
 * The layout after one step of `id`, or null where the widget cannot go
 * further that way. Up and down skip the rows that compaction would undo, so
 * each step passes the widget above or below it.
 */
export function stepLayout(layout: Layout, id: string, step: PlacementStep, cols: number): Layout | null {
    const item = getLayoutItem(layout, id);
    if (!item) return null;
    const { x = 0, y = 0, w = 0, h = 0 } = DELTA[step];
    // The default constraints read the columns and the rows, no measure in pixels.
    const context = { cols, maxRows: Infinity, containerWidth: 0, containerHeight: 0, rowHeight: 0, margin: [0, 0] as const, layout };
    if (w || h) {
        const size = applySizeConstraints(defaultConstraints, { ...item, maxH: Math.min(item.maxH ?? MAX_WIDGET_ROWS, MAX_WIDGET_ROWS) }, item.w + w, item.h + h, 'se', context);
        if (size.w === item.w && size.h === item.h) return null;
        return storable(
            verticalCompactor.compact(
                // A copy: compaction writes into the items it pushes.
                cloneLayout(layout.map((other) => (other === item ? { ...item, ...size } : other))),
                cols,
            ),
        );
    }
    if (x) {
        const to = applyPositionConstraints(defaultConstraints, item, item.x + x, item.y, context);
        return to.x === item.x ? null : storable(moveTo(layout, id, to.x, item.y, cols));
    }
    const furthest = y < 0 ? item.y : bottom(layout) - item.y;
    for (let rows = 1; rows <= furthest; rows += 1) {
        const moved = moveTo(layout, id, item.x, item.y + y * rows, cols);
        if ((getLayoutItem(moved, id)!.y - item.y) * y > 0) return storable(moved);
    }
    return null;
}
