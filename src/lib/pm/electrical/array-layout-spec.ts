/**
 * The array layout's part of the spec (Islestone module A34a; Islestone's
 * `src/lib/electrical/array-layout-spec.ts`, sub-phase 4.6e, same licensor; its
 * owner decision 414; its `docs/electrical.md`, "The array layout and the
 * underlay"): its shape type, grid bounds and typed values
 * (`ARRAY_LAYOUT_FIELDS`, the spec's own fields where a symbol has them) in one
 * table, and the two validators made from it, the module's Zod schema and
 * tldraw's structural validators, as the symbols' are; and the measured line's
 * length "Set scale" takes (the scale itself is the document record's, in
 * `spec.ts`). A module of its own so the pages that read only the spec's fields
 * (Settings → Equipment library) do not carry the layout in their first load:
 * the bundler keeps every export of a module it loads. Client-safe; no tldraw
 * code.
 */
import { z } from 'zod';

import {
    BOUND,
    check,
    designation,
    ELECTRICAL_FIELDS,
    EQUIPMENT_ID_PROP,
    equipmentIdSchema,
    fieldCheck,
    isDesignation,
    optional,
    zodOf,
    type ElectricalFieldName,
    type ElectricalFieldSpec,
    type ElectricalPropValidator,
    type EquipmentKind,
} from './spec';

/** The array layout's tldraw shape type (Islestone's ADR 0006 "Array layout"; decision 414). */
export const ARRAY_LAYOUT_SHAPE_TYPE = 'islestone-array-layout';
/** How the modules stand in the grid: their long side up the plan (portrait) or across it (landscape). */
export const ARRAY_LAYOUT_ORIENTATIONS = ['portrait', 'landscape'] as const;
export type ArrayLayoutOrientation = (typeof ARRAY_LAYOUT_ORIENTATIONS)[number];
/**
 * The grid's bounds: rows and columns each at most 100, at most 2,000 modules
 * a layout (the canvas's shape cap, decision 389: a larger roof is drawn as
 * several layouts), and at most 100 strings named in one layout.
 */
export const ARRAY_LAYOUT_LIMITS = { rows: 100, columns: 100, modules: 2_000, strings: 100 } as const;
/**
 * The array layout's typed values (the map's "a module reference, tilt and
 * azimuth as properties"): the module's manufacturer, model and size as a PV
 * module carries them, the gaps between modules in a row and between rows,
 * and which way the modules face. Each is the symbols' field where one
 * exists, so it means one thing on both; none is required to draw.
 */
export const ARRAY_LAYOUT_FIELDS = {
    manufacturer: ELECTRICAL_FIELDS.manufacturer,
    model: ELECTRICAL_FIELDS.model,
    moduleWidthMm: ELECTRICAL_FIELDS.moduleWidthMm,
    moduleHeightMm: ELECTRICAL_FIELDS.moduleHeightMm,
    columnGapMm: { kind: 'number', unit: 'mm', min: 0, max: 10_000 },
    rowGapMm: { kind: 'number', unit: 'mm', min: 0, max: 10_000 },
    tiltDeg: ELECTRICAL_FIELDS.tiltDeg,
    azimuthDeg: ELECTRICAL_FIELDS.azimuthDeg,
} as const satisfies Record<string, ElectricalFieldSpec>;
export type ArrayLayoutFieldName = keyof typeof ARRAY_LAYOUT_FIELDS;
/** The equipment library's kinds picked onto a layout (decision 579, #6913): its module, no other equipment. */
export const ARRAY_LAYOUT_EQUIPMENT_KINDS: readonly EquipmentKind[] = ['pv-module'];
/** The values a layout takes from a module's entry: those that say what the module is, never its gaps or how it faces. */
export const ARRAY_LAYOUT_LIBRARY_FIELDS = Object.keys(ARRAY_LAYOUT_FIELDS).filter(
    (name): name is ElectricalFieldName => name in ELECTRICAL_FIELDS && (ELECTRICAL_FIELDS[name as ElectricalFieldName] as ElectricalFieldSpec).perDesign !== true,
);
/**
 * An array layout's props: its designation, its grid (`rows` × `columns`,
 * `orientation`), its typed values, the strings its modules belong to
 * (`strings`: string symbols' shape ids, each once) and, for every module in
 * reading order (row by row, left to right), the string it belongs to
 * (`cells`: 0 for none, `n` for `strings[n - 1]`), its drawn size
 * (`w`, `h`: canvas units, from the grid, the module's size and the drawing's
 * scale; `src/lib/pm/electrical/layout.ts`), and the equipment library's entry
 * its module's values were copied from (`equipmentId`, as a symbol's; decision
 * 579, #6913).
 */
export type ArrayLayoutShapeProps = {
    designation: string;
    rows: number;
    columns: number;
    orientation: ArrayLayoutOrientation;
    strings: string[];
    cells: number[];
    w: number;
    h: number;
    equipmentId?: string;
} & Partial<Record<ArrayLayoutFieldName, number | string>>;
/** A string symbol's shape id as a layout names it (tldraw's `shape:` id form). */
export const ARRAY_LAYOUT_STRING_ID_PATTERN = /^shape:[A-Za-z0-9_-]{1,64}$/;

/** A measured line's real length, typed by the person (m): what "Set scale" divides the line by. */
export const MEASURED_LENGTH_FIELD = { kind: 'number', unit: 'm', min: 0.01, max: 100_000 } as const satisfies ElectricalFieldSpec;

const layoutSize = z.number().gt(0).lte(BOUND);
const layoutCount = (max: number) => z.number().int().gte(1).lte(max);
const layoutStringId = z.string().regex(ARRAY_LAYOUT_STRING_ID_PATTERN);

/**
 * An array layout's props (the module's side, 4.6e): strict, each value within
 * its bounds, and the grid whole: one cell for each module (`rows` ×
 * `columns`, at most `ARRAY_LAYOUT_LIMITS.modules`), each naming no string or
 * one of `strings`, and no string named twice.
 */
export const arrayLayoutPropsSchema = z
    .object({
        designation,
        rows: layoutCount(ARRAY_LAYOUT_LIMITS.rows),
        columns: layoutCount(ARRAY_LAYOUT_LIMITS.columns),
        orientation: z.enum(ARRAY_LAYOUT_ORIENTATIONS),
        strings: z.array(layoutStringId).max(ARRAY_LAYOUT_LIMITS.strings),
        cells: z.array(z.number().int().gte(0).lte(ARRAY_LAYOUT_LIMITS.strings)).max(ARRAY_LAYOUT_LIMITS.modules),
        w: layoutSize,
        h: layoutSize,
        equipmentId: equipmentIdSchema.optional(),
        ...Object.fromEntries(Object.entries(ARRAY_LAYOUT_FIELDS).map(([name, spec]) => [name, zodOf(spec).optional()])),
    })
    .strict()
    .refine(
        (p) =>
            p.rows * p.columns <= ARRAY_LAYOUT_LIMITS.modules &&
            p.cells.length === p.rows * p.columns &&
            p.cells.every((c) => c <= p.strings.length) &&
            new Set(p.strings).size === p.strings.length,
    );

const isLayoutCount = (max: number) => (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= max;
const isLayoutSize = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= BOUND;

/**
 * The array layout's props as tldraw validates them (4.6e): each prop on its
 * own and bounded; that the cells fill the grid and name its strings is the
 * Zod side's, which the binding applies to every local and remote record.
 */
export const ARRAY_LAYOUT_SHAPE_PROPS: Record<string, ElectricalPropValidator<unknown>> = {
    designation: check('a designation', isDesignation),
    rows: check('a number of rows', isLayoutCount(ARRAY_LAYOUT_LIMITS.rows)),
    columns: check('a number of columns', isLayoutCount(ARRAY_LAYOUT_LIMITS.columns)),
    orientation: check('an orientation', (v) => (ARRAY_LAYOUT_ORIENTATIONS as readonly unknown[]).includes(v)),
    strings: check(
        'the strings',
        (v) => Array.isArray(v) && v.length <= ARRAY_LAYOUT_LIMITS.strings && v.every((id) => typeof id === 'string' && ARRAY_LAYOUT_STRING_ID_PATTERN.test(id)),
    ),
    cells: check(
        'the modules',
        (v) =>
            Array.isArray(v) &&
            v.length <= ARRAY_LAYOUT_LIMITS.modules &&
            v.every((c) => typeof c === 'number' && Number.isInteger(c) && c >= 0 && c <= ARRAY_LAYOUT_LIMITS.strings),
    ),
    w: check('a width', isLayoutSize),
    h: check('a height', isLayoutSize),
    equipmentId: EQUIPMENT_ID_PROP,
    ...Object.fromEntries(Object.entries(ARRAY_LAYOUT_FIELDS).map(([name, spec]) => [name, check(`a valid ${name}`, optional(fieldCheck(spec)))])),
};
