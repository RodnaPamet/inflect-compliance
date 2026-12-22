/**
 * The array layout and the drawing's scale (Islestone module A34a; Islestone's
 * `src/lib/electrical/layout.ts`, sub-phase 4.6e, same licensor; its owner
 * decision 414; the 4.6 map's "Layout beyond the SLD"; its ADR 0006 "Array
 * layout" and "Underlay"; its `docs/electrical.md`, "The array layout and the
 * underlay").
 *
 * An array layout is a grid of modules on a plan: rows × columns of one
 * module, portrait or landscape, with the gaps between them, drawn at the
 * drawing's scale (canvas units per metre, from one measured line) so its
 * size on the plan is real. Each module may belong to one string (a PV
 * string, a PV array or a lone PV module symbol of the single-line diagram),
 * and the string table reads that membership from the layouts.
 *
 *   - `arrayLayoutSize`: the drawn size of a grid, to scale when the drawing
 *     has a scale and the module its size, else at a nominal size marked "Not
 *     to scale" (`toScale: false`).
 *   - `changeArrayLayout`: a change of the inspector applied to a layout's
 *     props: the grid's cells kept by row and column when it grows or
 *     shrinks, strings no module names any more dropped, the size worked out
 *     again.
 *   - `assignModules`: modules put in a string (or taken out of one).
 *   - `layoutPlacements`: for every string symbol, how many modules the
 *     drawing's layouts place in it and in which layouts.
 *   - `scaleFromLine`: the scale a measured line gives.
 *
 * Nothing here is stored but what the person's own edits write on the shape
 * and the document record. Client-safe and pure.
 */
import {
    SCALE_FIELDS,
} from './spec';
import { ARRAY_LAYOUT_LIMITS, ARRAY_LAYOUT_SHAPE_TYPE, ARRAY_LAYOUT_STRING_ID_PATTERN, type ArrayLayoutOrientation, arrayLayoutPropsSchema, type ArrayLayoutShapeProps } from './array-layout-spec';

/**
 * A module's nominal size in canvas units when the layout cannot be drawn to
 * scale (no scale on the drawing, or no module size typed), portrait, and the
 * gap drawn between modules then. A drawing size only: no value is assumed.
 */
export const NOMINAL_MODULE_UNITS = { short: 40, long: 64, gap: 4 } as const;

/**
 * A string's colour in an array layout, in the order the layout names its
 * strings, then again: the canvas reads each theme's chart series first and
 * falls back to these; the pack's PDF (4.6g) draws these.
 */
export const STRING_FILL_COLOURS = ['#3a6ea5', '#0f766e', '#7c3aed', '#be185d', '#15803d', '#b45309'] as const;

/** A new layout: two rows of six portrait modules, no string, no value typed. */
export function defaultArrayLayoutProps(unitsPerMetre?: number): ArrayLayoutShapeProps {
    const base: ArrayLayoutShapeProps = { designation: '', rows: 2, columns: 6, orientation: 'portrait', strings: [], cells: new Array<number>(12).fill(0), w: 1, h: 1 };
    const { w, h } = arrayLayoutSize(base, unitsPerMetre);
    return { ...base, w, h };
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined);
const gap = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);

/** Whether a scale value is one the drawing may hold. */
export function isScale(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value >= SCALE_FIELDS.unitsPerMetre.min && value <= SCALE_FIELDS.unitsPerMetre.max;
}

/** One module's box in canvas units: its short side across in portrait, its long side across in landscape. */
export function moduleBox(
    props: Pick<ArrayLayoutShapeProps, 'orientation' | 'moduleWidthMm' | 'moduleHeightMm' | 'columnGapMm' | 'rowGapMm'>,
    unitsPerMetre: number | undefined,
): { w: number; h: number; columnGap: number; rowGap: number; toScale: boolean } {
    const width = num(props.moduleWidthMm);
    const height = num(props.moduleHeightMm);
    const portrait = (props.orientation as ArrayLayoutOrientation) !== 'landscape';
    if (isScale(unitsPerMetre) && width !== undefined && height !== undefined) {
        const short = Math.min(width, height);
        const long = Math.max(width, height);
        const perMm = unitsPerMetre / 1_000;
        return {
            w: (portrait ? short : long) * perMm,
            h: (portrait ? long : short) * perMm,
            columnGap: (gap(props.columnGapMm) ?? 0) * perMm,
            rowGap: (gap(props.rowGapMm) ?? 0) * perMm,
            toScale: true,
        };
    }
    const { short, long, gap: g } = NOMINAL_MODULE_UNITS;
    return { w: portrait ? short : long, h: portrait ? long : short, columnGap: g, rowGap: g, toScale: false };
}

/** The bounds a drawn size is kept within (the canvas schema's sizes). */
const SIZE_MIN = 0.01;
const SIZE_MAX = 10_000_000;
const clampSize = (n: number) => Math.min(SIZE_MAX, Math.max(SIZE_MIN, Math.round(n * 100) / 100));

/** A layout's drawn size, and whether it is to scale (module docblock). */
export function arrayLayoutSize(
    props: Pick<ArrayLayoutShapeProps, 'rows' | 'columns' | 'orientation' | 'moduleWidthMm' | 'moduleHeightMm' | 'columnGapMm' | 'rowGapMm'>,
    unitsPerMetre: number | undefined,
): { w: number; h: number; toScale: boolean } {
    const box = moduleBox(props, unitsPerMetre);
    const rows = Math.max(1, Math.trunc(props.rows) || 1);
    const columns = Math.max(1, Math.trunc(props.columns) || 1);
    return {
        w: clampSize(columns * box.w + (columns - 1) * box.columnGap),
        h: clampSize(rows * box.h + (rows - 1) * box.rowGap),
        toScale: box.toScale,
    };
}

/**
 * Each module's box as the layout draws it: from the module's real size and
 * gaps when the layout is to scale, nominal otherwise, so the gaps keep their
 * proportion to the modules.
 */
export function drawnModuleBoxes(props: ArrayLayoutShapeProps, unitsPerMetre: number | undefined): Array<{ index: number; row: number; column: number; x: number; y: number; w: number; h: number }> {
    const box = moduleBox(props, unitsPerMetre);
    const size = arrayLayoutSize(props, unitsPerMetre);
    // The shape's own size wins (another editor may have drawn it at another scale): stretch to it.
    const sx = size.w > 0 ? props.w / size.w : 1;
    const sy = size.h > 0 ? props.h / size.h : 1;
    const out: Array<{ index: number; row: number; column: number; x: number; y: number; w: number; h: number }> = [];
    for (let row = 0; row < props.rows; row += 1) {
        for (let column = 0; column < props.columns; column += 1) {
            out.push({
                index: row * props.columns + column,
                row,
                column,
                x: column * (box.w + box.columnGap) * sx,
                y: row * (box.h + box.rowGap) * sy,
                w: box.w * sx,
                h: box.h * sy,
            });
        }
    }
    return out;
}

/** The string each module belongs to (its shape id), or `null`, in reading order. */
export function moduleStrings(props: Pick<ArrayLayoutShapeProps, 'strings' | 'cells'>): Array<string | null> {
    return props.cells.map((c) => (c >= 1 ? (props.strings[c - 1] ?? null) : null));
}

/** Cells and the strings legend from each module's string: strings in first-use order, none named twice, none unused. */
function packStrings(perModule: ReadonlyArray<string | null>): { strings: string[]; cells: number[] } {
    const strings: string[] = [];
    const index = new Map<string, number>();
    const cells = perModule.map((id) => {
        if (id === null) return 0;
        let n = index.get(id);
        if (n === undefined) {
            if (strings.length >= ARRAY_LAYOUT_LIMITS.strings) return 0;
            strings.push(id);
            n = strings.length;
            index.set(id, n);
        }
        return n;
    });
    return { strings, cells };
}

/** A change to a layout's values: a value set, or (`undefined`) taken off. */
export type ArrayLayoutChange = Partial<Record<keyof ArrayLayoutShapeProps, unknown>>;

/**
 * A layout's props after the inspector's change (module docblock): rows and
 * columns change the grid, each module keeping its string by row and column;
 * an emptied value is taken off; the size is worked out again at `unitsPerMetre`.
 * The answer is a layout the schema admits, or `null` when the change is not
 * one (out of bounds, more modules than a layout holds).
 */
export function changeArrayLayout(props: ArrayLayoutShapeProps, change: ArrayLayoutChange, unitsPerMetre: number | undefined): ArrayLayoutShapeProps | null {
    const next: Record<string, unknown> = { ...props };
    for (const [key, value] of Object.entries(change)) {
        if (key === 'strings' || key === 'cells' || key === 'w' || key === 'h') continue;
        if (value === undefined) delete next[key];
        else next[key] = value;
    }
    const rows = next.rows as number;
    const columns = next.columns as number;
    if (rows !== props.rows || columns !== props.columns) {
        const before = moduleStrings(props);
        const perModule: Array<string | null> = [];
        for (let r = 0; r < rows; r += 1) {
            for (let c = 0; c < columns; c += 1) perModule.push(r < props.rows && c < props.columns ? (before[r * props.columns + c] ?? null) : null);
        }
        Object.assign(next, packStrings(perModule));
    }
    const sized = { ...next, ...arrayLayoutSize(next as ArrayLayoutShapeProps, unitsPerMetre) } as Record<string, unknown>;
    delete sized.toScale;
    const parsed = arrayLayoutPropsSchema.safeParse(sized);
    return parsed.success ? (parsed.data as ArrayLayoutShapeProps) : null;
}

/** The layout drawn again at a scale (the drawing's scale changed): only its size moves. */
export function rescaleArrayLayout(props: ArrayLayoutShapeProps, unitsPerMetre: number | undefined): ArrayLayoutShapeProps {
    const { w, h } = arrayLayoutSize(props, unitsPerMetre);
    return w === props.w && h === props.h ? props : { ...props, w, h };
}

/**
 * Put the modules at `indexes` in the string `stringId` (a string symbol's
 * shape id), or take them out of any string (`null`). Indexes outside the
 * grid are ignored; a string past the layout's cap of strings is refused
 * (`null`), as is an id that is not a shape's.
 */
export function assignModules(props: ArrayLayoutShapeProps, indexes: readonly number[], stringId: string | null): ArrayLayoutShapeProps | null {
    if (stringId !== null && !ARRAY_LAYOUT_STRING_ID_PATTERN.test(stringId)) return null;
    const perModule = moduleStrings(props);
    for (const i of indexes) if (Number.isInteger(i) && i >= 0 && i < perModule.length) perModule[i] = stringId;
    const known = new Set(perModule.filter((id): id is string => id !== null));
    if (known.size > ARRAY_LAYOUT_LIMITS.strings) return null;
    return { ...props, ...packStrings(perModule) };
}

/** A drawing's shape as the layouts are read from it. */
export interface LayoutDrawingShape {
    id: string;
    type: string;
    props: unknown;
}

/** One layout a string has modules in. */
export interface LayoutPlacement {
    id: string;
    designation: string;
    modules: number;
}
/** A string's modules in the drawing's layouts: how many in all, and in which layouts (by designation, then id). */
export interface StringPlacement {
    modules: number;
    layouts: LayoutPlacement[];
}

/**
 * For every string symbol a layout names, how many of the drawing's layout
 * modules belong to it and in which layouts (module docblock). A layout the
 * schema refuses is left out; a string id no symbol has is still counted
 * here, and its reader decides (the string table reads only its own rows).
 */
export function layoutPlacements(shapes: readonly LayoutDrawingShape[]): Map<string, StringPlacement> {
    const out = new Map<string, StringPlacement>();
    const layouts = shapes.filter((s) => s.type === ARRAY_LAYOUT_SHAPE_TYPE).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (const shape of layouts) {
        const parsed = arrayLayoutPropsSchema.safeParse(shape.props);
        if (!parsed.success) continue;
        const props = parsed.data as ArrayLayoutShapeProps;
        const counts = new Map<string, number>();
        for (const id of moduleStrings(props)) if (id !== null) counts.set(id, (counts.get(id) ?? 0) + 1);
        for (const [id, modules] of counts) {
            const entry = out.get(id) ?? { modules: 0, layouts: [] };
            entry.modules += modules;
            entry.layouts.push({ id: shape.id, designation: props.designation.trim(), modules });
            out.set(id, entry);
        }
    }
    return out;
}

/** The scale a line `lengthUnits` long on the canvas gives when it is `metres` long: canvas units per metre, or `null` outside the scale's bounds. */
export function scaleFromLine(lengthUnits: number, metres: number): number | null {
    if (!Number.isFinite(lengthUnits) || !Number.isFinite(metres) || lengthUnits <= 0 || metres <= 0) return null;
    const scale = Math.round((lengthUnits / metres) * 10_000) / 10_000;
    return isScale(scale) ? scale : null;
}
