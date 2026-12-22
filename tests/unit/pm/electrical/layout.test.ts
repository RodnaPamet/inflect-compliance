/**
 * The array layout and the drawing's scale (Islestone module A34a; Islestone's
 * `tests/unit/electrical/layout.test.ts`, sub-phase 4.6e, same licensor;
 * `src/lib/pm/electrical/layout.ts`; owner decision 414): a grid drawn to scale
 * from the module's real size and the scale, nominal and "Not to scale"
 * otherwise; the grid kept by row and column when it changes; modules put in a
 * string and taken out; the membership the string table reads; and the scale one
 * measured line gives.
 */
import fc from 'fast-check';

import {
    arrayLayoutSize,
    assignModules,
    changeArrayLayout,
    defaultArrayLayoutProps,
    drawnModuleBoxes,
    layoutPlacements,
    moduleStrings,
    NOMINAL_MODULE_UNITS,
    rescaleArrayLayout,
    scaleFromLine,
} from '@/lib/pm/electrical/layout';
import { ARRAY_LAYOUT_LIMITS, ARRAY_LAYOUT_SHAPE_TYPE, arrayLayoutPropsSchema, type ArrayLayoutShapeProps } from '@/lib/pm/electrical/array-layout-spec';

const MODULE = { moduleWidthMm: 1100, moduleHeightMm: 1700 };

function layout(over: Partial<ArrayLayoutShapeProps> = {}): ArrayLayoutShapeProps {
    const base = { ...defaultArrayLayoutProps(), ...over };
    return { ...base, cells: over.cells ?? new Array<number>(base.rows * base.columns).fill(0) };
}

describe('arrayLayoutSize', () => {
    it('draws the grid to scale from the module, its orientation, the gaps and the scale', () => {
        // Portrait: 1.1 m across, 1.7 m up; 50 units a metre; 20 mm gaps.
        expect(arrayLayoutSize({ rows: 2, columns: 3, orientation: 'portrait', ...MODULE, columnGapMm: 20, rowGapMm: 20 }, 50)).toEqual({ w: 167, h: 171, toScale: true });
        // Landscape turns the module: 1.7 m across, 1.1 m up.
        expect(arrayLayoutSize({ rows: 2, columns: 3, orientation: 'landscape', ...MODULE }, 50)).toEqual({ w: 255, h: 110, toScale: true });
        // The module's width and height may be typed either way round: the short side is across in portrait.
        expect(arrayLayoutSize({ rows: 1, columns: 1, orientation: 'portrait', moduleWidthMm: 1700, moduleHeightMm: 1100 }, 50)).toEqual({ w: 55, h: 85, toScale: true });
    });

    it('draws a nominal grid, not to scale, without a scale or without the module size', () => {
        const nominal = { rows: 2, columns: 3, orientation: 'portrait' as const };
        const expected = {
            w: 3 * NOMINAL_MODULE_UNITS.short + 2 * NOMINAL_MODULE_UNITS.gap,
            h: 2 * NOMINAL_MODULE_UNITS.long + NOMINAL_MODULE_UNITS.gap,
            toScale: false,
        };
        expect(arrayLayoutSize(nominal, undefined)).toEqual(expected);
        expect(arrayLayoutSize({ ...nominal, ...MODULE }, undefined)).toEqual(expected);
        expect(arrayLayoutSize({ ...nominal, moduleWidthMm: 1100 }, 50)).toEqual(expected);
        expect(arrayLayoutSize({ ...nominal, ...MODULE, moduleWidthMm: 0 }, 50)).toEqual(expected);
        // A scale outside its bounds is no scale.
        expect(arrayLayoutSize({ ...nominal, ...MODULE }, 0)).toEqual(expected);
    });

    it('lays every module inside the drawn size, in reading order, whatever the scale', () => {
        fc.assert(
            fc.property(
                fc.integer({ min: 1, max: 12 }),
                fc.integer({ min: 1, max: 12 }),
                fc.constantFrom('portrait' as const, 'landscape' as const),
                fc.option(fc.double({ min: 0.5, max: 500, noNaN: true }), { nil: undefined }),
                fc.integer({ min: 0, max: 200 }),
                (rows, columns, orientation, scale, gapMm) => {
                    const props = layout({ rows, columns, orientation, ...MODULE, columnGapMm: gapMm, rowGapMm: gapMm });
                    const sized = { ...props, ...arrayLayoutSize(props, scale) };
                    const boxes = drawnModuleBoxes(sized, scale);
                    expect(boxes).toHaveLength(rows * columns);
                    expect(boxes.map((b) => b.index)).toEqual(boxes.map((_, i) => i));
                    for (const b of boxes) {
                        expect(b.x).toBeGreaterThanOrEqual(-1e-6);
                        expect(b.y).toBeGreaterThanOrEqual(-1e-6);
                        expect(b.x + b.w).toBeLessThanOrEqual(sized.w + 0.05);
                        expect(b.y + b.h).toBeLessThanOrEqual(sized.h + 0.05);
                    }
                },
            ),
        );
    });
});

describe('changeArrayLayout', () => {
    it('keeps each module in its string by row and column when the grid grows or shrinks', () => {
        const start = assignModules(layout({ rows: 2, columns: 3 }), [0, 1, 4], 'shape:s1')!;
        const s2 = assignModules(start, [5], 'shape:s2')!;
        expect(moduleStrings(s2)).toEqual(['shape:s1', 'shape:s1', null, null, 'shape:s1', 'shape:s2']);
        const wider = changeArrayLayout(s2, { columns: 4 }, undefined)!;
        expect(moduleStrings(wider)).toEqual(['shape:s1', 'shape:s1', null, null, null, 'shape:s1', 'shape:s2', null]);
        const narrower = changeArrayLayout(wider, { columns: 2, rows: 1 }, undefined)!;
        // The second row and the third column are gone, and with them every module of S2: it leaves the legend.
        expect(moduleStrings(narrower)).toEqual(['shape:s1', 'shape:s1']);
        expect(narrower.strings).toEqual(['shape:s1']);
        expect(arrayLayoutPropsSchema.safeParse(narrower).success).toBe(true);
    });

    it('sets and takes off values, works the size out again, and refuses what the schema refuses', () => {
        const typed = changeArrayLayout(layout(), { ...MODULE, tiltDeg: 30, designation: 'Roof A' }, 50)!;
        expect(typed).toMatchObject({ ...MODULE, tiltDeg: 30, designation: 'Roof A', w: arrayLayoutSize(typed, 50).w, h: arrayLayoutSize(typed, 50).h });
        const cleared = changeArrayLayout(typed, { tiltDeg: undefined }, 50)!;
        expect('tiltDeg' in cleared).toBe(false);
        expect(changeArrayLayout(typed, { tiltDeg: 91 }, 50)).toBeNull();
        expect(changeArrayLayout(typed, { rows: 50, columns: 50 }, 50)).toBeNull();
        // The grid's own bookkeeping is not the inspector's to write.
        expect(changeArrayLayout(typed, { cells: [9], strings: ['shape:x'], w: 3 }, 50)).toEqual(typed);
    });

    it('draws a layout again at a new scale, only its size moving', () => {
        const props = changeArrayLayout(layout(), MODULE, 50)!;
        const at100 = rescaleArrayLayout(props, 100);
        expect(at100).toEqual({ ...props, w: props.w * 2, h: props.h * 2 });
        expect(rescaleArrayLayout(props, 50)).toBe(props);
    });
});

describe('assignModules', () => {
    it('puts modules in a string and takes them out, the strings named once in first-use order', () => {
        const a = assignModules(layout({ rows: 1, columns: 4 }), [3, 1], 'shape:s2')!;
        const b = assignModules(a, [0], 'shape:s1')!;
        expect(b.strings).toEqual(['shape:s1', 'shape:s2']);
        expect(moduleStrings(b)).toEqual(['shape:s1', 'shape:s2', null, 'shape:s2']);
        const c = assignModules(b, [1, 3, 99, -1], null)!;
        expect(c.strings).toEqual(['shape:s1']);
        expect(moduleStrings(c)).toEqual(['shape:s1', null, null, null]);
        expect(assignModules(c, [0], 'S1')).toBeNull();
    });

    it(`holds at most ${ARRAY_LAYOUT_LIMITS.strings} strings in a layout`, () => {
        let props = layout({ rows: 11, columns: 10 });
        for (let i = 0; i < ARRAY_LAYOUT_LIMITS.strings; i += 1) props = assignModules(props, [i], `shape:s${i}`)!;
        expect(props.strings).toHaveLength(ARRAY_LAYOUT_LIMITS.strings);
        expect(assignModules(props, [105], 'shape:one-more')).toBeNull();
        expect(assignModules(props, [105], 'shape:s3')).not.toBeNull();
    });

    it('always answers a layout the schema admits', () => {
        fc.assert(
            fc.property(
                fc.array(fc.tuple(fc.array(fc.integer({ min: -2, max: 30 }), { maxLength: 6 }), fc.option(fc.constantFrom('shape:a', 'shape:b', 'shape:c'), { nil: null })), { maxLength: 12 }),
                (steps) => {
                    let props = layout({ rows: 4, columns: 6 });
                    for (const [indexes, id] of steps) props = assignModules(props, indexes, id) ?? props;
                    expect(arrayLayoutPropsSchema.safeParse(props).success).toBe(true);
                },
            ),
        );
    });
});

describe('layoutPlacements', () => {
    it('counts each string’s modules over every layout the schema admits', () => {
        const one = assignModules(layout({ designation: 'Roof A', rows: 1, columns: 3 }), [0, 1], 'shape:s1')!;
        const two = assignModules(layout({ designation: ' Roof B ', rows: 1, columns: 2 }), [0, 1], 'shape:s1')!;
        const placements = layoutPlacements([
            { id: 'shape:l2', type: ARRAY_LAYOUT_SHAPE_TYPE, props: two },
            { id: 'shape:l1', type: ARRAY_LAYOUT_SHAPE_TYPE, props: one },
            { id: 'shape:bad', type: ARRAY_LAYOUT_SHAPE_TYPE, props: { ...one, cells: [1] } },
            { id: 'shape:x', type: 'text', props: one },
        ]);
        expect(placements.get('shape:s1')).toEqual({
            modules: 4,
            layouts: [
                { id: 'shape:l1', designation: 'Roof A', modules: 2 },
                { id: 'shape:l2', designation: 'Roof B', modules: 2 },
            ],
        });
        expect([...placements.keys()]).toEqual(['shape:s1']);
    });
});

describe('scaleFromLine', () => {
    it('gives the canvas units a metre a measured line holds, within the scale’s bounds', () => {
        expect(scaleFromLine(400, 8)).toBe(50);
        expect(scaleFromLine(100, 3)).toBe(33.3333);
        expect(scaleFromLine(0, 8)).toBeNull();
        expect(scaleFromLine(400, 0)).toBeNull();
        expect(scaleFromLine(1, 1_000)).toBeNull();
        expect(scaleFromLine(1e9, 1)).toBeNull();
        expect(scaleFromLine(Number.NaN, 1)).toBeNull();
    });
});
